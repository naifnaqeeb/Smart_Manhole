#!/usr/bin/env python3
"""
serial_bridge.py — ESP32 Serial Bridge for Smart Manhole Dashboard
===================================================================
Reads serial output from a connected ESP32 (or Wokwi via virtual COM port)
and forwards each data line to the Flask dashboard via HTTP POST.

Usage:
  python serial_bridge.py                    # auto-detect port
  python serial_bridge.py COM3               # specify port
  python serial_bridge.py COM3 115200        # specify port + baud rate

Requirements:
  pip install pyserial requests

The bridge:
  - Reconnects automatically on disconnect
  - Filters only valid ESP32 data lines (must start with "MQ4:")
  - POST each line to http://localhost:5000/serial
"""

import sys
import time
import requests

DASHBOARD_URL = "http://localhost:5000/serial"
RETRY_DELAY   = 3   # seconds between reconnect attempts


def post_line(line: str) -> None:
    """POST a single serial line to the Flask dashboard."""
    try:
        resp = requests.post(
            DASHBOARD_URL,
            json={"line": line},
            timeout=2
        )
        print(f"  → Dashboard: {resp.status_code} | {line[:60]}")
    except requests.exceptions.ConnectionError:
        print("  → Dashboard unreachable — is Flask running on port 5000?")
    except Exception as e:
        print(f"  → POST error: {e}")


def run_bridge(port: str, baud: int = 115200) -> None:
    """Main loop: open serial port, read lines, forward to dashboard."""
    try:
        import serial
    except ImportError:
        print("[ERROR] pyserial not installed. Run:  pip install pyserial requests")
        sys.exit(1)

    print(f"\n[serial_bridge] Connecting to {port} @ {baud} baud...")
    print(f"[serial_bridge] Forwarding to: {DASHBOARD_URL}\n")

    while True:
        try:
            with serial.Serial(port, baud, timeout=2) as ser:
                print(f"[serial_bridge] ✔ Connected to {port}")
                while True:
                    try:
                        raw  = ser.readline()
                        if not raw:
                            continue
                        line = raw.decode("utf-8", errors="ignore").strip()
                        if line.startswith("MQ4:"):
                            print(f"[ESP32] {line}")
                            post_line(line)
                        elif line:
                            # Print other serial output (boot messages etc.) but don't forward
                            print(f"[ESP32 dbg] {line}")
                    except UnicodeDecodeError:
                        pass

        except serial.SerialException as e:
            print(f"[serial_bridge] Serial error: {e}")
            print(f"[serial_bridge] Retrying in {RETRY_DELAY}s...")
            time.sleep(RETRY_DELAY)
        except KeyboardInterrupt:
            print("\n[serial_bridge] Stopped by user.")
            sys.exit(0)
        except Exception as e:
            print(f"[serial_bridge] Unexpected error: {e}")
            time.sleep(RETRY_DELAY)


def auto_detect_port() -> str | None:
    """Try to find the ESP32 COM port automatically."""
    try:
        import serial.tools.list_ports
        ports = list(serial.tools.list_ports.comports())
        print("[serial_bridge] Available ports:")
        for p in ports:
            print(f"  {p.device} — {p.description}")

        # Prefer known ESP32 USB-UART chips
        for p in ports:
            desc = p.description.upper()
            if any(chip in desc for chip in ("CP210", "CH340", "CH341", "FTDI", "USB SERIAL", "UART")):
                return p.device

        # Fallback: first available port
        if ports:
            return ports[0].device
    except Exception as e:
        print(f"[serial_bridge] Port scan error: {e}")
    return None


if __name__ == "__main__":
    port = sys.argv[1] if len(sys.argv) > 1 else None
    baud = int(sys.argv[2]) if len(sys.argv) > 2 else 115200

    if not port:
        port = auto_detect_port()
        if not port:
            print("[serial_bridge] ERROR: No COM port found.")
            print("  Usage: python serial_bridge.py COM3")
            print("  Or use Manual Slider mode in the dashboard.")
            sys.exit(1)
        print(f"[serial_bridge] Auto-detected: {port}")

    run_bridge(port, baud)
