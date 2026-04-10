/* ═══════════════════════════════════════════════════════════════
   Smart Manhole Monitor — script.js
   Modules: ModeManager · ManualControls · AlertManager ·
            ManholeViz · ChartManager · LogManager · DataPoller
═══════════════════════════════════════════════════════════════ */

document.addEventListener("DOMContentLoaded", () => {

// ─── Shared State ────────────────────────────────────────────────────────────
const state = {
    mode:        "manual",   // "manual" | "serial"
    lastStatus:  null,       // previous alert status for change detection
    alertCount:  0,          // total alerts fired this session
    startTime:   Date.now()
};

// ─── Tiny DOM helper ─────────────────────────────────────────────────────────
const $ = id => document.getElementById(id);
const fmt = (n, d = 1) => parseFloat(n).toFixed(d);
const nowStr = () => new Date().toLocaleTimeString("en-IN", { hour12: false });

// ─── Live Clock ───────────────────────────────────────────────────────────────
(function clockTick() {
    $("header-clock").textContent = nowStr();
    setTimeout(clockTick, 1000);
})();

// ─── Session Uptime ───────────────────────────────────────────────────────────
setInterval(() => {
    const s = Math.floor((Date.now() - state.startTime) / 1000);
    const h = String(Math.floor(s / 3600)).padStart(2, "0");
    const m = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
    const sec = String(s % 60).padStart(2, "0");
    $("pr-uptime").textContent = `${h}:${m}:${sec}`;
}, 1000);


/* ═══════════════════════════════════════════════════════════════
   MODE MANAGER
   Handles the Manual ↔ Live ESP32 toggle pill.
═══════════════════════════════════════════════════════════════ */
const ModeManager = (() => {
    const modeBtns    = document.querySelectorAll(".mode-btn");
    const overlay     = $("serial-mode-overlay");
    const sliders     = document.querySelectorAll(".sensor-slider");
    const tiltCb      = $("tilt");

    function applyMode(mode) {
        state.mode = mode;

        // Update toggle buttons
        modeBtns.forEach(b => b.classList.toggle("active", b.dataset.mode === mode));

        // Show/hide overlay, enable/disable controls
        if (mode === "serial") {
            overlay.classList.remove("hidden");
            sliders.forEach(s => { s.disabled = true; });
            tiltCb.disabled = true;
        } else {
            overlay.classList.add("hidden");
            sliders.forEach(s => { s.disabled = false; });
            tiltCb.disabled = false;
        }

        $("pr-mode").textContent     = mode === "serial" ? "Live ESP32" : "Manual";
        $("meta-conn").textContent   = mode === "serial" ? "Serial / WiFi" : "WiFi";

        // Persist to backend
        fetch("/mode", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ mode })
        }).catch(console.error);
    }

    modeBtns.forEach(btn =>
        btn.addEventListener("click", () => applyMode(btn.dataset.mode))
    );

    return { applyMode };
})();


/* ═══════════════════════════════════════════════════════════════
   MANUAL CONTROLS
   Slider fill track + live POST to /update on every input event.
═══════════════════════════════════════════════════════════════ */
const ManualControls = (() => {
    const sliders = document.querySelectorAll(".sensor-slider");
    const tiltCb  = $("tilt");

    const labelMap = {
        mq4: $("mq4-val"), mq135: $("mq135-val"), mq136: $("mq136-val"),
        water: $("water-val"), temperature: $("temperature-val"), humidity: $("humidity-val")
    };

    // Build fill % for CSS gradient trick
    function syncFill(slider) {
        const min = parseFloat(slider.min);
        const max = parseFloat(slider.max);
        const val = parseFloat(slider.value);
        const pct = ((val - min) / (max - min)) * 100;
        slider.style.setProperty("--fill", pct + "%");
        const key = slider.dataset.key;
        if (labelMap[key]) labelMap[key].textContent = slider.value;
    }

    async function postUpdate() {
        if (state.mode !== "manual") return;
        const payload = {
            mq4:         parseFloat($("mq4").value),
            mq135:       parseFloat($("mq135").value),
            mq136:       parseFloat($("mq136").value),
            water:       parseFloat($("water").value),
            temperature: parseFloat($("temperature").value),
            humidity:    parseFloat($("humidity").value),
            tilt:        tiltCb.checked ? 1 : 0
        };
        try {
            await fetch("/update", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(payload)
            });
        } catch (e) { console.error("update error:", e); }
    }

    // Initialize fill + wire listeners
    sliders.forEach(slider => {
        syncFill(slider);
        slider.addEventListener("input", () => { syncFill(slider); postUpdate(); });
    });
    tiltCb.addEventListener("change", postUpdate);
})();


/* ═══════════════════════════════════════════════════════════════
   ALERT MANAGER
   Detects status transitions and fires rich toast notifications.
═══════════════════════════════════════════════════════════════ */
const AlertManager = (() => {
    const container = $("toast-container");

    const TOAST_CFG = {
        OVERFLOW: {
            cls:   "danger",
            icon:  "🌊",
            title: "🚨 OVERFLOW ALERT DETECTED",
            msg:   "Water level critical — Manhole MH-01 at risk"
        },
        GAS: {
            cls:   "danger",
            icon:  "☣️",
            title: "☢️ GAS ALERT DETECTED",
            msg:   "Toxic gas threshold exceeded — Evacuate area around MH-01"
        },
        TAMPER: {
            cls:   "danger",
            icon:  "🚪",
            title: "⚠️ TAMPER DETECTED",
            msg:   "Manhole cover displaced — Possible theft or accident at MH-01"
        },
        ENV: {
            cls:   "warning",
            icon:  "🌡️",
            title: "⚠️ ENV WARNING",
            msg:   "Temperature or humidity exceeded safe threshold"
        },
        SAFE: {
            cls:   "safe",
            icon:  "✅",
            title: "System Returned to Safe State",
            msg:   "All sensor readings within normal range — MH-01 secure"
        }
    };

    function dismissToast(toast) {
        toast.classList.add("fade-out");
        toast.addEventListener("animationend", () => toast.remove(), { once: true });
    }

    function showToast(status) {
        const cfg = TOAST_CFG[status];
        if (!cfg) return;

        const toast = document.createElement("div");
        toast.className = `toast ${cfg.cls}`;
        toast.innerHTML = `
            <span class="toast-icon">${cfg.icon}</span>
            <div class="toast-content">
                <div class="toast-title">${cfg.title}</div>
                <div class="toast-msg">${cfg.msg}</div>
            </div>
            <button class="toast-close" aria-label="Close notification">✕</button>
            <div class="toast-progress"></div>
        `;
        toast.querySelector(".toast-close").addEventListener("click", () => dismissToast(toast));
        container.appendChild(toast);

        // Auto-dismiss after 5 s
        setTimeout(() => {
            if (toast.isConnected) dismissToast(toast);
        }, 5000);
    }

    function check(newStatus) {
        if (newStatus === state.lastStatus) return;   // no change — do nothing

        // Only show toast when transitioning from one state (not on first load)
        if (state.lastStatus !== null) {
            showToast(newStatus);
        }

        // Count danger alerts
        if (["OVERFLOW", "GAS", "TAMPER", "ENV"].includes(newStatus)) {
            state.alertCount++;
            $("pr-alerts").textContent = state.alertCount;
        }

        state.lastStatus = newStatus;
    }

    return { check, showToast };
})();


/* ═══════════════════════════════════════════════════════════════
   MANHOLE VISUALIZATION
   Animated SVG cross-section reacting to live sensor data.

   SVG shaft coordinates (fixed):
     SHAFT_TOP=79  SHAFT_BOTTOM=261  SHAFT_H=182
     SHAFT_LEFT=52  SHAFT_W=96

   Water mapping:
     sensor `water` = ultrasonic distance from sensor to water (cm)
     Low distance → HIGH water level (danger)
     fillFraction = clamp(1 - water/100, 0.05, 0.95)
═══════════════════════════════════════════════════════════════ */
const ManholeViz = (() => {
    const SHAFT_TOP  = 79;
    const SHAFT_BOT  = 261;
    const SHAFT_H    = SHAFT_BOT - SHAFT_TOP;   // 182 px

    const waterFill     = $("water-fill");
    const waterShimmer  = $("water-shimmer");
    const gasParticles  = $("gas-particles");
    const overflowArrows= $("overflow-arrows");
    const alertRing     = $("svg-alert-ring");
    const vizStatusText = $("viz-status-text");
    const lidGroup      = $("lid-group");

    const STATUS_META = {
        SAFE:     { color: "#10b981", label: "● SAFE"      },
        OVERFLOW: { color: "#ef4444", label: "⚠ OVERFLOW"  },
        GAS:      { color: "#a3e635", label: "⚠ GAS"       },
        TAMPER:   { color: "#f59e0b", label: "⚠ TAMPER"    },
        ENV:      { color: "#f59e0b", label: "! ENV WARN"   }
    };

    function update(data) {
        const water  = parseFloat(data.sensors.water);
        const status = data.status;
        const isOverflow = status === "OVERFLOW";
        const isGas      = status === "GAS";
        const isTamper   = status === "TAMPER";
        const isDanger   = ["OVERFLOW", "GAS", "TAMPER"].includes(status);

        // ── Water fill ──
        const fraction  = Math.min(0.95, Math.max(0.05, 1 - water / 100));
        const fillH     = fraction * SHAFT_H;
        const fillY     = SHAFT_BOT - fillH;

        waterFill.setAttribute("y",      fillY.toFixed(1));
        waterFill.setAttribute("height", fillH.toFixed(1));
        waterShimmer.setAttribute("y",   (fillY - 2).toFixed(1));

        // Water colour: blue normally, red on overflow
        waterFill.setAttribute("fill",        isOverflow ? "url(#waterGradDanger)" : "url(#waterGrad)");
        waterShimmer.setAttribute("fill",     isOverflow ? "#f87171" : "#93c5fd");

        // ── Gas particles ──
        gasParticles.setAttribute("opacity",   isGas ? "1" : "0");

        // ── Overflow arrows ──
        overflowArrows.setAttribute("opacity", isOverflow ? "1" : "0");

        // ── Alert ring ──
        alertRing.setAttribute("opacity",      isDanger ? "0.85" : "0");
        alertRing.setAttribute("stroke",
            status === "GAS" ? "#a3e635" :
            status === "ENV" ? "#f59e0b" : "#ef4444");

        // ── Lid tilt ──
        lidGroup.style.transform = isTamper
            ? "rotate(-28deg)"
            : "rotate(0deg)";

        // ── Status text ──
        const meta = STATUS_META[status] || STATUS_META.SAFE;
        vizStatusText.setAttribute("fill", meta.color);
        vizStatusText.textContent = meta.label;
    }

    return { update };
})();


/* ═══════════════════════════════════════════════════════════════
   CHART MANAGER
   Three Chart.js line charts (gas · water · env) with tab UI.
   Polls /history every 3 s.
═══════════════════════════════════════════════════════════════ */
const ChartManager = (() => {
    // ── Shared Chart.js defaults ──────────────────────────────
    const GRID_COLOR = "rgba(255,255,255,0.04)";
    const TICK_OPTS  = { color: "#475569", font: { size: 9, family: "JetBrains Mono" } };

    const baseOpts = {
        responsive:          true,
        maintainAspectRatio: false,
        animation:           { duration: 350 },
        interaction:         { mode: "index", intersect: false },
        plugins: {
            legend: {
                labels: {
                    color:    "#94a3b8",
                    font:     { size: 11, family: "Inter" },
                    boxWidth: 12,
                    padding:  14
                }
            },
            tooltip: {
                backgroundColor: "#0f1e33",
                titleColor:      "#e2e8f0",
                bodyColor:       "#94a3b8",
                borderColor:     "rgba(59,130,246,0.25)",
                borderWidth:     1,
                padding:         10
            }
        },
        scales: {
            x: {
                ticks: { ...TICK_OPTS, maxRotation: 0, maxTicksLimit: 8 },
                grid:  { color: GRID_COLOR }
            },
            y: {
                ticks: { ...TICK_OPTS },
                grid:  { color: GRID_COLOR }
            }
        }
    };

    function ds(label, color, fill = true) {
        return {
            label,
            data: [],
            borderColor:     color,
            backgroundColor: color.replace(")", ", 0.08)").replace("rgb(", "rgba(").replace("#", "rgba(").replace(/^rgba\(([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2}), 0\.08\)$/, (_, r, g, b) =>
                `rgba(${parseInt(r,16)}, ${parseInt(g,16)}, ${parseInt(b,16)}, 0.08)`),
            borderWidth: 2,
            pointRadius: 0,
            tension:     0.4,
            fill
        };
    }

    // Simpler helper for background fill
    function mkDs(label, hex, fillDs = true) {
        const r = parseInt(hex.slice(1,3),16);
        const g = parseInt(hex.slice(3,5),16);
        const b = parseInt(hex.slice(5,7),16);
        return {
            label,
            data:            [],
            borderColor:     hex,
            backgroundColor: `rgba(${r},${g},${b},0.08)`,
            borderWidth:     2,
            pointRadius:     0,
            tension:         0.4,
            fill:            fillDs
        };
    }

    // ── Gas Chart ─────────────────────────────────────────────
    const gasChart = new Chart($("gas-chart"), {
        type: "line",
        data: {
            labels: [],
            datasets: [
                mkDs("MQ4 Methane", "#f59e0b"),
                mkDs("MQ135 Air Quality", "#3b82f6"),
                mkDs("MQ136 H₂S", "#a78bfa")
            ]
        },
        options: {
            ...baseOpts,
            scales: {
                ...baseOpts.scales,
                y: { ...baseOpts.scales.y, min: 0, suggestedMax: 4000,
                     title: { display: true, text: "ppm", color: "#475569", font: { size: 9 } } }
            }
        }
    });

    // ── Water Chart ───────────────────────────────────────────
    const waterChart = new Chart($("water-chart"), {
        type: "line",
        data: {
            labels: [],
            datasets: [
                mkDs("Water Distance (cm)", "#60a5fa"),
                {
                    label:       "Overflow Threshold (15cm)",
                    data:        [],
                    borderColor: "#f59e0b",
                    borderWidth: 1.5,
                    borderDash:  [6, 4],
                    pointRadius: 0,
                    fill:        false,
                    tension:     0
                }
            ]
        },
        options: {
            ...baseOpts,
            scales: {
                ...baseOpts.scales,
                y: { ...baseOpts.scales.y, min: 0, max: 100, reverse: false,
                     title: { display: true, text: "cm", color: "#475569", font: { size: 9 } } }
            }
        }
    });

    // ── Env Chart (dual-axis) ────────────────────────────────
    const envChart = new Chart($("env-chart"), {
        type: "line",
        data: {
            labels: [],
            datasets: [
                { ...mkDs("Temperature (°C)", "#f87171", false), yAxisID: "y"  },
                { ...mkDs("Humidity (%)",     "#38bdf8", false), yAxisID: "y1" }
            ]
        },
        options: {
            ...baseOpts,
            scales: {
                x:  baseOpts.scales.x,
                y:  { ...baseOpts.scales.y, position: "left",
                      ticks: { ...TICK_OPTS, color: "#f87171" },
                      title: { display: true, text: "°C", color: "#f87171", font: { size: 9 } } },
                y1: { ...baseOpts.scales.y, position: "right",
                      grid: { display: false },
                      ticks: { ...TICK_OPTS, color: "#38bdf8" },
                      title: { display: true, text: "%",  color: "#38bdf8", font: { size: 9 } } }
            }
        }
    });

    // ── Tab Switching ─────────────────────────────────────────
    const chartMap = { gas: gasChart, water: waterChart, env: envChart };
    const canvasIds = { gas: "gas-chart", water: "water-chart", env: "env-chart" };

    document.querySelectorAll(".chart-tab").forEach(tab => {
        tab.addEventListener("click", () => {
            document.querySelectorAll(".chart-tab").forEach(t => t.classList.remove("active"));
            tab.classList.add("active");
            const key = tab.dataset.chart;
            Object.entries(canvasIds).forEach(([k, cid]) => {
                const el = $(cid);
                if (k === key) {
                    el.classList.remove("chart-hidden");
                    // Force resize so Chart.js fills new visible space
                    requestAnimationFrame(() => chartMap[k].resize());
                } else {
                    el.classList.add("chart-hidden");
                }
            });
        });
    });

    // ── Data update ───────────────────────────────────────────
    const MAX_PTS = 40;

    function trim(arr) { return arr.slice(-MAX_PTS); }

    function updateCharts(history) {
        if (!history || !history.length) return;

        const labels = trim(history.map(h => h.time));
        const mq4    = trim(history.map(h => h.mq4));
        const mq135  = trim(history.map(h => h.mq135));
        const mq136  = trim(history.map(h => h.mq136));
        const water  = trim(history.map(h => h.water));
        const thresh = trim(history.map(() => 15));   // constant 15 cm line
        const temp   = trim(history.map(h => h.temperature));
        const hum    = trim(history.map(h => h.humidity));

        gasChart.data.labels             = labels;
        gasChart.data.datasets[0].data   = mq4;
        gasChart.data.datasets[1].data   = mq135;
        gasChart.data.datasets[2].data   = mq136;
        gasChart.update("none");

        waterChart.data.labels           = labels;
        waterChart.data.datasets[0].data = water;
        waterChart.data.datasets[1].data = thresh;
        waterChart.update("none");

        envChart.data.labels             = labels;
        envChart.data.datasets[0].data   = temp;
        envChart.data.datasets[1].data   = hum;
        envChart.update("none");
    }

    return { updateCharts };
})();


/* ═══════════════════════════════════════════════════════════════
   LOG MANAGER
   Polls /logs every 2 s, renders colour-coded terminal entries.
═══════════════════════════════════════════════════════════════ */
const LogManager = (() => {
    const container  = $("log-container");
    let   lastCount  = 0;

    function render(logs) {
        if (!logs || logs.length === lastCount) return;
        lastCount = logs.length;

        container.innerHTML = "";
        logs.forEach(log => {
            const div = document.createElement("div");
            div.className = `log-entry ${log.severity || "info"}`;
            div.innerHTML =
                `<span class="log-time">[${log.time}]</span>` +
                `<span class="log-msg">${log.message}</span>`;
            container.appendChild(div);
        });
        // Auto-scroll to latest
        container.scrollTop = container.scrollHeight;
    }

    async function fetchLogs() {
        try {
            const r = await fetch("/logs");
            render(await r.json());
        } catch (_) { /* silent — server may not be ready */ }
    }

    $("clear-logs-btn").addEventListener("click", () => {
        container.innerHTML =
            `<div class="log-entry info">
                <span class="log-time">[${nowStr()}]</span>
                <span class="log-msg">Log cleared.</span>
            </div>`;
        lastCount = 0;
    });

    setInterval(fetchLogs, 2000);
    fetchLogs();
})();


/* ═══════════════════════════════════════════════════════════════
   DASHBOARD RENDERER
   Central function — takes /data response and pushes to every
   UI component simultaneously.
═══════════════════════════════════════════════════════════════ */
function updateDashboard(data) {
    if (!data) return;

    const s      = data.sensors;
    const status = data.status;

    // ── Sensor card values ───────────────────────────────────
    $("disp-mq4").textContent         = `${fmt(s.mq4, 0)} ppm`;
    $("disp-mq135").textContent       = `${fmt(s.mq135, 0)} ppm`;
    $("disp-mq136").textContent       = `${fmt(s.mq136, 0)} ppm`;
    $("disp-water").textContent       = `${fmt(s.water, 0)} cm`;
    $("disp-temperature").textContent = `${fmt(s.temperature, 1)} °C`;
    $("disp-humidity").textContent    = `${fmt(s.humidity, 1)} %`;
    $("disp-tilt").textContent        = s.tilt === 1 ? "TILTED ⚠" : "Normal";

    // ── Bar fills ────────────────────────────────────────────
    // Gas: 0–4000 ppm → 0–100%
    $("bar-mq4").style.width         = Math.min(100, s.mq4 / 40).toFixed(1) + "%";
    $("bar-mq135").style.width       = Math.min(100, s.mq135 / 40).toFixed(1) + "%";
    $("bar-mq136").style.width       = Math.min(100, s.mq136 / 40).toFixed(1) + "%";
    // Water: distance low = fill high (invert)
    $("bar-water").style.width       = Math.min(100, Math.max(0, 100 - s.water)).toFixed(1) + "%";
    // Temp: -10 to 60 °C range
    $("bar-temp").style.width        = Math.min(100, Math.max(0, (s.temperature + 10) / 70 * 100)).toFixed(1) + "%";
    // Humidity: direct %
    $("bar-hum").style.width         = Math.min(100, s.humidity).toFixed(1) + "%";
    // Tilt: binary
    $("bar-tilt").style.width        = s.tilt === 1 ? "100%" : "0%";

    // ── Sensor card alert states ─────────────────────────────
    function setCard(id, alert, warn) {
        const el = $(id);
        el.classList.remove("alert-state", "warn-state");
        if (alert)      el.classList.add("alert-state");
        else if (warn)  el.classList.add("warn-state");
    }
    setCard("card-mq4",    s.mq4   > 2000, s.mq4   > 1500);
    setCard("card-mq135",  s.mq135 > 2000, s.mq135 > 1500);
    setCard("card-mq136",  s.mq136 > 2000, s.mq136 > 1500);
    setCard("card-water",  s.water < 15,   s.water  < 30);
    setCard("card-temp",   s.temperature > 45, s.temperature > 40);
    setCard("card-hum",    s.humidity > 90,    s.humidity     > 80);
    setCard("card-tilt",   s.tilt === 1,   false);

    // ── LCD display ──────────────────────────────────────────
    $("lcd-screen").textContent = data.lcd_line1 || data.lcd_message || "SYSTEM SAFE";
    $("lcd-line2").textContent  = data.lcd_line2  || `T:${fmt(s.temperature)}C H:${fmt(s.humidity)}%`;

    const lcdColors = {
        OVERFLOW: { color: "#ff3333", shadow: "rgba(255,50,50,0.9)" },
        GAS:      { color: "#ff3333", shadow: "rgba(255,50,50,0.9)" },
        TAMPER:   { color: "#ff3333", shadow: "rgba(255,50,50,0.9)" },
        ENV:      { color: "#ffaa00", shadow: "rgba(255,165,0,0.8)" },
        SAFE:     { color: "#0bff0b", shadow: "rgba(11,255,11,0.75)"}
    };
    const lc = lcdColors[status] || lcdColors.SAFE;
    $("lcd-screen").style.color      = lc.color;
    $("lcd-screen").style.textShadow = `0 0 10px ${lc.shadow}`;

    // ── LED ──────────────────────────────────────────────────
    $("led-indicator").className = `led ${data.led.toLowerCase()}`;
    $("led-state").textContent   = data.led;

    // ── Buzzer ───────────────────────────────────────────────
    const buzzerOn = data.buzzer === "ON";
    $("buzzer-indicator").className = `buzzer ${buzzerOn ? "on" : "off"}`;
    $("buzzer-icon").className      = `fas fa-volume-${buzzerOn ? "up" : "mute"}`;
    $("buzzer-text").textContent    = buzzerOn ? "ON" : "OFF";

    // ── Main status alert box ────────────────────────────────
    const alertBox = $("status-alert");
    const STATUS_UI = {
        SAFE:     { cls: "safe",    icon: "fas fa-circle-check",         label: "SYSTEM SAFE",    badge: "safe",    badgeTxt: "PRIORITY 0 — SAFE",      pr: "—"         },
        ENV:      { cls: "warning", icon: "fas fa-triangle-exclamation", label: "ENV WARNING",    badge: "warning", badgeTxt: "PRIORITY 4 — MEDIUM",    pr: "MEDIUM"    },
        TAMPER:   { cls: "danger",  icon: "fas fa-door-open",            label: "TAMPER ALERT",   badge: "alert",   badgeTxt: "PRIORITY 3 — HIGH",      pr: "HIGH"      },
        GAS:      { cls: "danger",  icon: "fas fa-skull-crossbones",     label: "GAS ALERT",      badge: "alert",   badgeTxt: "PRIORITY 2 — CRITICAL",  pr: "CRITICAL"  },
        OVERFLOW: { cls: "danger",  icon: "fas fa-water",                label: "OVERFLOW ALERT", badge: "alert",   badgeTxt: "PRIORITY 1 — EMERGENCY", pr: "EMERGENCY" }
    };
    const ui = STATUS_UI[status] || STATUS_UI.SAFE;
    alertBox.className                  = `status-alert ${ui.cls}`;
    $("status-icon").className          = ui.icon;
    $("system-status").textContent      = ui.label;
    $("priority-badge").className       = `priority-badge ${ui.badge}`;
    $("priority-badge").textContent     = ui.badgeTxt;
    $("pr-level").textContent           = ui.pr;

    // ── Metadata strip ───────────────────────────────────────
    $("meta-updated").textContent = nowStr();

    // ── Delegate to sub-systems ──────────────────────────────
    ManholeViz.update(data);
    AlertManager.check(status);
}


/* ═══════════════════════════════════════════════════════════════
   DATA POLLER
   Polls /data every 1 s, /history every 3 s.
   Manages the connection status badge.
═══════════════════════════════════════════════════════════════ */
async function pollData() {
    try {
        const r    = await fetch("/data");
        const data = await r.json();
        updateDashboard(data);

        // Connection healthy
        const badge   = $("conn-badge");
        const dot     = $("conn-dot");
        const txt     = $("conn-text");
        badge.style.background   = "rgba(16,185,129,0.10)";
        badge.style.borderColor  = "rgba(16,185,129,0.25)";
        badge.style.color        = "#10b981";
        dot.style.background     = "#10b981";
        dot.style.boxShadow      = "0 0 6px #10b981";
        txt.textContent          = state.mode === "serial" ? "Serial Live" : "Online";
    } catch (_) {
        // Connection lost
        const dot = $("conn-dot");
        const txt = $("conn-text");
        dot.style.background  = "#ef4444";
        dot.style.boxShadow   = "0 0 6px #ef4444";
        txt.textContent       = "Offline";
    }
}

async function pollHistory() {
    try {
        const r       = await fetch("/history");
        const history = await r.json();
        ChartManager.updateCharts(history);
    } catch (_) { /* silent */ }
}

// Kick off polling
setInterval(pollData,    1000);
setInterval(pollHistory, 3000);
pollData();
pollHistory();

}); // end DOMContentLoaded
