// Drop into client/src/components/RoverControl.jsx and render <RoverControl /> on any page.
// Talks to the ESP32's /cmd endpoint. By default it goes through the Vite proxy at /rover
// (no CORS or mixed-content problems); set VITE_ROVER_URL to call the rover directly instead.

import { useEffect, useRef, useState } from "react";
import "./RoverControl.css";

const ROVER_URL = import.meta.env.VITE_ROVER_URL || "/rover";
const SEND_EVERY_MS = 80;     // the rover stops if it hears nothing for 400 ms
const REQUEST_TIMEOUT_MS = 500;
const PAD = 240;              // joystick diameter (px)
const KNOB = 84;
const LIMIT = (PAD - KNOB) / 2;

export default function RoverControl() {
  const padRef = useRef(null);
  const stick = useRef({ x: 0, y: 0 });       // -100..100, + = right / forward
  const keys = useRef({});
  const busy = useRef(false);
  const speedRef = useRef(60);

  const [knob, setKnob] = useState({ dx: 0, dy: 0 });
  const [speed, setSpeed] = useState(60);
  const [enabled, setEnabled] = useState(false);
  const [link, setLink] = useState("idle");   // idle | ok | lost
  const [dist, setDist] = useState({ f: null, r: null, fb: false, rb: false });

  speedRef.current = speed;

  // ---- joystick ----
  function moveTo(e) {
    const b = padRef.current.getBoundingClientRect();
    let dx = e.clientX - b.left - PAD / 2;
    let dy = e.clientY - b.top - PAD / 2;
    const m = Math.hypot(dx, dy);
    if (m > LIMIT) { dx *= LIMIT / m; dy *= LIMIT / m; }
    setKnob({ dx, dy });
    stick.current = { x: Math.round((dx / LIMIT) * 100), y: Math.round((-dy / LIMIT) * 100) };
  }
  function release() {
    setKnob({ dx: 0, dy: 0 });
    stick.current = { x: 0, y: 0 };
  }

  // ---- keyboard (WASD / arrows) ----
  useEffect(() => {
    const down = (e) => {
      const k = e.key.toLowerCase();
      if (["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright"].includes(k)) {
        const t = e.target;
        const typing =
          t.isContentEditable ||
          t.tagName === "TEXTAREA" ||
          t.tagName === "SELECT" ||
          (t.tagName === "INPUT" && !["checkbox", "radio", "range", "button"].includes(t.type));
        if (typing) return;   // don't hijack text fields like the student search
        e.preventDefault();
        keys.current[k] = true;
      }
    };
    const up = (e) => { keys.current[e.key.toLowerCase()] = false; };
    const clear = () => { keys.current = {}; release(); };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", clear);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", clear);
    };
  }, []);

  function keyXY() {
    const k = keys.current;
    const f = (k.w || k.arrowup ? 1 : 0) - (k.s || k.arrowdown ? 1 : 0);
    const t = (k.d || k.arrowright ? 1 : 0) - (k.a || k.arrowleft ? 1 : 0);
    return f || t ? { x: t * 100, y: f * 100 } : null;
  }

  // ---- command loop (also acts as the heartbeat) ----
  useEffect(() => {
    if (!enabled) { setLink("idle"); return; }
    const id = setInterval(async () => {
      if (busy.current) return;
      busy.current = true;
      let { x, y } = stick.current;
      const k = keyXY();
      if (k && !x && !y) ({ x, y } = k);
      if (document.hidden) { x = 0; y = 0; }
      try {
        const res = await fetch(`${ROVER_URL}/cmd?x=${x}&y=${y}&s=${speedRef.current}`, {
          cache: "no-store",
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });
        const j = await res.json();
        setDist({ f: j.f, r: j.r, fb: j.fb === 1, rb: j.rb === 1 });
        setLink("ok");
      } catch {
        setLink("lost");
      } finally {
        busy.current = false;
      }
    }, SEND_EVERY_MS);
    return () => {
      clearInterval(id);
      // Explicit stop when the panel is closed or driving is turned off.
      fetch(`${ROVER_URL}/cmd?x=0&y=0`, { cache: "no-store" }).catch(() => {});
    };
  }, [enabled]);

  const showCm = (cm) => (cm == null ? "--" : cm < 0 ? "clear" : `${cm} cm`);
  const status = {
    idle: "Driving is off. Turn it on to take control.",
    ok: dist.fb || dist.rb ? "Connected. Obstacle close: that direction is blocked." : "Connected",
    lost: "No link. The rover has stopped. Check that it's on the same Wi-Fi.",
  }[link];

  return (
    <section className="rover">
      <header className="rover__head">
        <h2>Rover control</h2>
        <label className="rover__toggle">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          Enable driving
        </label>
      </header>

      <div className="rover__dist">
        <div className={`rover__box ${dist.fb ? "is-blocked" : ""}`}>Front<b>{showCm(dist.f)}</b></div>
        <div className={`rover__box ${dist.rb ? "is-blocked" : ""}`}>Rear<b>{showCm(dist.r)}</b></div>
      </div>

      <div
        ref={padRef}
        className={`rover__pad ${enabled ? "" : "is-disabled"}`}
        style={{ width: PAD, height: PAD }}
        onPointerDown={(e) => { if (!enabled) return; e.currentTarget.setPointerCapture(e.pointerId); moveTo(e); }}
        onPointerMove={(e) => { if (e.currentTarget.hasPointerCapture(e.pointerId)) moveTo(e); }}
        onPointerUp={release}
        onPointerCancel={release}
      >
        <div
          className="rover__knob"
          style={{ width: KNOB, height: KNOB, left: LIMIT + knob.dx, top: LIMIT + knob.dy }}
        />
      </div>

      <label className="rover__speed">
        Speed {speed}%
        <input type="range" min="20" max="100" value={speed} onChange={(e) => setSpeed(+e.target.value)} />
      </label>

      <p className={`rover__status is-${link}`}>{status}</p>
      <p className="rover__hint">Drag the joystick, or use WASD / arrow keys.</p>
    </section>
  );
}