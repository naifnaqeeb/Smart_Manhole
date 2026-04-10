from flask import Flask, render_template, request, jsonify
from collections import deque
from datetime import datetime

app = Flask(__name__)

# ─── Global Sensor State ──────────────────────────────────────────────────────
sensor_data = {
    "mq4": 0,
    "mq135": 0,
    "mq136": 0,
    "water": 20,
    "tilt": 0,
    "temperature": 25.0,
    "humidity": 60.0
}

# ─── System State ─────────────────────────────────────────────────────────────
current_mode = "manual"   # "manual" or "serial"
last_status   = "SAFE"

log_buffer     = deque(maxlen=100)   # timestamped event log
history_buffer = deque(maxlen=60)    # rolling 60-point sensor history

manhole_meta = {
    "id":           "MH-01",
    "location":     "Main St & 5th Ave",
    "lat":          "12.9716° N",
    "lng":          "77.5946° E",
    "connectivity": "WiFi"
}


# ─── Alert Logic  (mirrors ESP32 priority order exactly) ─────────────────────
def analyze_system_state():
    water       = sensor_data["water"]
    mq4         = sensor_data["mq4"]
    mq135       = sensor_data["mq135"]
    mq136       = sensor_data["mq136"]
    tilt        = sensor_data["tilt"]
    temperature = sensor_data["temperature"]
    humidity    = sensor_data["humidity"]

    if water < 15:
        return {"status": "OVERFLOW", "lcd_line1": "OVERFLOW ALERT",
                "lcd_line2": f"Water:{int(water)}cm      ",
                "led": "RED",  "buzzer": "ON"}
    elif mq4 > 2000 or mq135 > 2000 or mq136 > 2000:
        peak = max(mq4, mq135, mq136)
        return {"status": "GAS",      "lcd_line1": "GAS ALERT",
                "lcd_line2": f"Peak:{int(peak)} ppm   ",
                "led": "RED",  "buzzer": "ON"}
    elif tilt == 1:
        return {"status": "TAMPER",   "lcd_line1": "TAMPER ALERT",
                "lcd_line2": "Cover Moved    ",
                "led": "RED",  "buzzer": "ON"}
    elif temperature > 45 or humidity > 90:
        return {"status": "ENV",      "lcd_line1": "ENV WARNING",
                "lcd_line2": f"T:{temperature:.1f}C H:{humidity:.0f}%",
                "led": "RED",  "buzzer": "OFF"}
    else:
        return {"status": "SAFE",     "lcd_line1": "SYSTEM SAFE",
                "lcd_line2": f"T:{temperature:.1f}C H:{humidity:.0f}%",
                "led": "GREEN","buzzer": "OFF"}


# ─── Helpers ──────────────────────────────────────────────────────────────────
def ts():
    return datetime.now().strftime("%H:%M:%S")


def add_log(message, severity="info"):
    log_buffer.append({"time": ts(), "message": message, "severity": severity})


def snapshot_history():
    history_buffer.append({
        "time":        ts(),
        "mq4":         sensor_data["mq4"],
        "mq135":       sensor_data["mq135"],
        "mq136":       sensor_data["mq136"],
        "water":       sensor_data["water"],
        "temperature": sensor_data["temperature"],
        "humidity":    sensor_data["humidity"]
    })


def process_update(source="manual"):
    """Called after every sensor mutation — detects state changes, logs, snapshots."""
    global last_status
    state      = analyze_system_state()
    new_status = state["status"]

    if new_status != last_status:
        sev_map = {
            "OVERFLOW": "danger", "GAS": "danger",
            "TAMPER":   "danger", "ENV": "warning", "SAFE": "safe"
        }
        sev = sev_map.get(new_status, "info")

        if new_status == "SAFE":
            add_log(f"System returned to SAFE state [{manhole_meta['id']}]", "safe")
        elif new_status == "OVERFLOW":
            add_log(f"⚠ OVERFLOW ALERT — Water dist: {sensor_data['water']}cm [{manhole_meta['id']}]", "danger")
            add_log("Buzzer activated", "danger")
        elif new_status == "GAS":
            add_log(f"⚠ GAS threshold exceeded at {manhole_meta['id']}", "danger")
            add_log(f"  MQ4:{int(sensor_data['mq4'])} MQ135:{int(sensor_data['mq135'])} MQ136:{int(sensor_data['mq136'])}", "danger")
            add_log("Buzzer activated", "danger")
        elif new_status == "TAMPER":
            add_log(f"⚠ TAMPER detected — cover opened at {manhole_meta['id']}", "danger")
            add_log("Buzzer activated", "danger")
        elif new_status == "ENV":
            add_log(f"! ENV WARNING — Temp:{sensor_data['temperature']:.1f}°C  Hum:{sensor_data['humidity']:.1f}%", "warning")

        last_status = new_status

    snapshot_history()


# ─── Routes ───────────────────────────────────────────────────────────────────
@app.route('/')
def index():
    return render_template('index.html')


# Manual slider update
@app.route('/update', methods=['POST'])
def update_data():
    global sensor_data
    try:
        data = request.json or {}
        for key in ["mq4", "mq135", "mq136", "water", "tilt", "temperature", "humidity"]:
            if key in data:
                sensor_data[key] = float(data[key])
        process_update("manual")
        return jsonify({"message": "success"})
    except Exception as e:
        return jsonify({"error": str(e)}), 400


# Live ESP32 serial line
@app.route('/serial', methods=['POST'])
def serial_input():
    """
    Accepts raw ESP32 serial string from serial_bridge.py.
    Format: MQ4:868,MQ135:843,MQ136:881,Water:38,Tilt:SAFE,Temp:23.50,Hum:80.50
    """
    global sensor_data
    try:
        body = request.json or {}
        line = body.get("line", "").strip()
        if not line:
            return jsonify({"error": "empty line"}), 400

        parsed = {}
        tilt_val = 0

        for part in line.split(","):
            part = part.strip()
            if ":" in part:
                key, val = part.split(":", 1)
                key = key.upper()
                if key == "MQ4":
                    parsed["mq4"] = float(val)
                elif key == "MQ135":
                    parsed["mq135"] = float(val)
                elif key == "MQ136":
                    parsed["mq136"] = float(val)
                elif key == "WATER":
                    parsed["water"] = float(val)
                elif key == "TEMP":
                    parsed["temperature"] = float(val)
                elif key == "HUM":
                    parsed["humidity"] = float(val)
                elif key == "TILT":
                    tilt_val = 1 if val.upper() == "TAMPER" else 0
            else:
                # No colon — could be bare "TAMPER" token
                if part.upper() == "TAMPER":
                    tilt_val = 1

        parsed["tilt"] = tilt_val
        for k, v in parsed.items():
            sensor_data[k] = v

        process_update("serial")
        return jsonify({"message": "parsed", "data": parsed})
    except Exception as e:
        return jsonify({"error": str(e)}), 400


# Main data endpoint (polled by frontend every 1s)
@app.route('/data', methods=['GET'])
def get_data():
    state = analyze_system_state()
    return jsonify({
        "sensors":    sensor_data,
        "status":     state["status"],
        "lcd_line1":  state["lcd_line1"],
        "lcd_line2":  state["lcd_line2"],
        # keep legacy field for compatibility
        "lcd_message": state["lcd_line1"],
        "led":        state["led"],
        "buzzer":     state["buzzer"],
        "mode":       current_mode,
        "meta":       manhole_meta
    })


# Activity log (polled every 2s)
@app.route('/logs', methods=['GET'])
def get_logs():
    return jsonify(list(log_buffer)[-50:])


# Historical sensor data for charts (polled every 3s)
@app.route('/history', methods=['GET'])
def get_history():
    return jsonify(list(history_buffer))


# Mode toggle
@app.route('/mode', methods=['GET', 'POST'])
def mode_endpoint():
    global current_mode
    if request.method == 'POST':
        data = request.json or {}
        new_mode = data.get("mode", "manual")
        if new_mode in ("manual", "serial"):
            current_mode = new_mode
            add_log(f"Input mode switched to: {new_mode.upper()}", "info")
        return jsonify({"mode": current_mode})
    return jsonify({"mode": current_mode})


# ─── Boot log ─────────────────────────────────────────────────────────────────
if __name__ == '__main__':
    add_log("Smart Manhole Monitoring System started", "safe")
    add_log(f"Manhole: {manhole_meta['id']} | {manhole_meta['location']}", "info")
    add_log("Mode: Manual Slider  |  Awaiting data...", "info")
    app.run(debug=True, host='0.0.0.0', port=5000)