import React, { useState, useEffect, useRef, useMemo } from 'react';
import { 
  Tv, 
  Battery, 
  Gauge, 
  Compass, 
  MapPin, 
  Signal, 
  Video, 
  Thermometer, 
  Cpu, 
  HardDrive, 
  RotateCw,
  Clock, 
  CheckCircle,
  AlertTriangle,
  Play,
  Square,
  Zap,
  Radio,
  ArrowUp,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  Hand,
  Anchor,
  VideoOff,
  Loader2
} from 'lucide-react';
import GlassCard from './GlassCard';

// Pi camera stream, e.g. http://<pi-ip>:5000/stream  (set in the frontend's .env)
const DEFAULT_STREAM_URL = import.meta.env.VITE_ROVER_STREAM_URL || '';
const RETRY_DELAY_MS = 3000;

// Model predictions from the Pi (/detections on the same address as the stream)
const DETECTION_POLL_MS = 200;
const DETECTION_STALE_MS = 2000;
const DEVICE_COLORS = { phone: '#ef4444', earbuds: '#f59e0b', smartwatch: '#a855f7' };

// Pi JSON -> boxes for the canvas overlay
function toOverlayBoxes(data) {
  const faces = (data.faces || []).map((f) => ({
    box: f.box,
    label: `Face ${Math.round(f.score * 100)}%`,
    color: '#10b981',
  }));
  const devices = (data.devices || []).map((d) => ({
    box: d.box,
    label: `${d.label} ${Math.round(d.score * 100)}%`,
    color: DEVICE_COLORS[d.label] || '#ef4444',
  }));
  return [...faces, ...devices];
}

// Banner colour for each verification state sent by the Pi
const VERIFY_STYLES = {
  verified: 'bg-emerald-600/90 border-emerald-300/60 text-white',
  already_verified: 'bg-emerald-600/90 border-emerald-300/60 text-white',
  checking: 'bg-amber-400/90 border-amber-200/60 text-slate-950',
  matching: 'bg-amber-400/90 border-amber-200/60 text-slate-950',
  no_face: 'bg-amber-400/90 border-amber-200/60 text-slate-950',
  multiple_faces: 'bg-amber-400/90 border-amber-200/60 text-slate-950',
  face_error: 'bg-amber-400/90 border-amber-200/60 text-slate-950',
  idle: 'bg-black/75 border-white/15 text-white',
  unavailable: 'bg-black/75 border-white/15 text-slate-300',
};
const VERIFY_ERROR_STYLE = 'bg-rose-600/90 border-rose-300/60 text-white';

export default function RoverView({
  rover = {},
  role,
  onSendCommand,
  theme = 'dark',
  streamUrl = DEFAULT_STREAM_URL,
}) {
  const [showBboxes, setShowBboxes] = useState(true);
  const [videoFilter, setVideoFilter] = useState('normal');
  const canvasRef = useRef(null);
  const imgRef = useRef(null);

  // Live camera feed state
  const [streamStatus, setStreamStatus] = useState(streamUrl ? 'connecting' : 'unconfigured'); // connecting | live | offline | unconfigured
  const [retryKey, setRetryKey] = useState(0);
  const [resolution, setResolution] = useState(null);

  // Quick action restriction check: only Operator, Exam Controller, or Admin can drive the chassis
  const canControl = ['Admin', 'Exam Controller', 'Operator'].includes(role);
  const isReadOnly = !canControl;
  const isLight = theme === 'light';

  const roverRef = useRef(rover);
  useEffect(() => {
    roverRef.current = rover;
  }, [rover]);

  // Live model predictions
  const [detections, setDetections] = useState([]);
  const [aiStatus, setAiStatus] = useState('connecting'); // connecting | live | offline
  const [detectionCounts, setDetectionCounts] = useState({ faces: 0, devices: 0 });
  const [verification, setVerification] = useState(null);
  const qrRef = useRef(null);

  const apiBase = useMemo(() => {
    try {
      return streamUrl ? new URL(streamUrl).origin : '';
    } catch {
      return '';
    }
  }, [streamUrl]);

  useEffect(() => {
    if (!apiBase) return;
    let cancelled = false;
    let timer;
    let lastTimestamp = 0;
    let lastChange = Date.now();

    const poll = async () => {
      const controller = new AbortController();
      const abortTimer = setTimeout(() => controller.abort(), 1500);
      try {
        const res = await fetch(`${apiBase}/detections`, { signal: controller.signal, cache: 'no-store' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = await res.json();
        if (cancelled) return;

        if (data.timestamp !== lastTimestamp) {
          lastTimestamp = data.timestamp;
          lastChange = Date.now();
        }
        // Results stopped updating: the models stalled, so don't show old boxes
        if (!data.timestamp || Date.now() - lastChange > DETECTION_STALE_MS) {
          setDetections([]);
          setDetectionCounts({ faces: 0, devices: 0 });
          setVerification(null);
          qrRef.current = null;
          setAiStatus(data.timestamp ? 'offline' : 'connecting');
        } else {
          setDetections(toOverlayBoxes(data));
          setDetectionCounts({ faces: (data.faces || []).length, devices: (data.devices || []).length });
          setVerification(data.verification || null);
          qrRef.current = data.qr || null;
          setAiStatus('live');
        }
      } catch {
        if (!cancelled) {
          setDetections([]);
          setDetectionCounts({ faces: 0, devices: 0 });
          setVerification(null);
          qrRef.current = null;
          setAiStatus('offline');
        }
      } finally {
        clearTimeout(abortTimer);
        if (!cancelled) timer = setTimeout(poll, DETECTION_POLL_MS);
      }
    };

    poll();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [apiBase]);

  const detectionsRef = useRef(detections);
  useEffect(() => {
    detectionsRef.current = detections;
  }, [detections]);

  // Reset when the stream URL changes
  useEffect(() => {
    setStreamStatus(streamUrl ? 'connecting' : 'unconfigured');
    setResolution(null);
    setRetryKey(0);
  }, [streamUrl]);

  // MJPEG streams don't fire onLoad reliably in every browser,
  // so watch for the first decoded frame instead
  useEffect(() => {
    if (streamStatus !== 'connecting') return;
    const timer = setInterval(() => {
      const img = imgRef.current;
      if (img && img.naturalWidth > 0) {
        setResolution({ w: img.naturalWidth, h: img.naturalHeight });
        setStreamStatus('live');
      }
    }, 250);
    return () => clearInterval(timer);
  }, [streamStatus, retryKey]);

  // Reconnect automatically when the stream drops
  useEffect(() => {
    if (streamStatus !== 'offline') return;
    const timer = setTimeout(() => {
      setStreamStatus('connecting');
      setRetryKey((k) => k + 1);
    }, RETRY_DELAY_MS);
    return () => clearTimeout(timer);
  }, [streamStatus]);

  // A new query string forces the browser to open a fresh connection on retry
  const streamSrc = streamUrl
    ? retryKey === 0
      ? streamUrl
      : `${streamUrl}${streamUrl.includes('?') ? '&' : '?'}retry=${retryKey}`
    : undefined;

  // CSS filters applied to the real video
  const imageFilter =
    videoFilter === 'infrared'
      ? 'grayscale(1) sepia(1) hue-rotate(-50deg) saturate(4) contrast(1.2)'
      : videoFilter === 'wireframe'
      ? 'grayscale(1) contrast(1.3) brightness(0.8)'
      : 'none';

  // Transparent overlay on top of the video: filter effects + detection boxes
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let animFrame;
    let angle = 0;

    const render = () => {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      angle += 0.02;

      if (videoFilter === 'infrared') {
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.25)';
        ctx.lineWidth = 1;
        for (let i = 0; i < canvas.height; i += 20) {
          ctx.beginPath();
          ctx.moveTo(0, i + Math.sin(angle + i) * 3);
          ctx.lineTo(canvas.width, i + Math.sin(angle + i) * 3);
          ctx.stroke();
        }
      } else if (videoFilter === 'wireframe') {
        ctx.strokeStyle = 'rgba(14, 165, 233, 0.35)';
        ctx.lineWidth = 1;
        for (let i = 0; i < canvas.width; i += 30) {
          ctx.beginPath(); ctx.moveTo(i, 0); ctx.lineTo(i, canvas.height); ctx.stroke();
        }
        for (let j = 0; j < canvas.height; j += 30) {
          ctx.beginPath(); ctx.moveTo(0, j); ctx.lineTo(canvas.width, j); ctx.stroke();
        }
      }

      // Model detection boxes from the Pi
      if (showBboxes) {
        ctx.font = 'bold 11px monospace';
        ctx.lineWidth = 2.5;
        for (const d of detectionsRef.current || []) {
          if (!d?.box) continue;
          const [x, y, w, h] = d.box;
          const color = d.color || '#10b981';
          ctx.strokeStyle = color;
          ctx.fillStyle = color;
          ctx.strokeRect(x * canvas.width, y * canvas.height, w * canvas.width, h * canvas.height);
          if (d.label) {
            ctx.fillText(d.label, x * canvas.width, Math.max(12, y * canvas.height - 5));
          }
        }

        // QR code outline
        const qr = qrRef.current;
        if (qr?.points?.length >= 3) {
          ctx.strokeStyle = qr.decoded ? '#3b82f6' : 'rgba(59, 130, 246, 0.5)';
          ctx.lineWidth = 3;
          ctx.beginPath();
          qr.points.forEach(([px, py], i) => {
            const cx = px * canvas.width;
            const cy = py * canvas.height;
            if (i === 0) ctx.moveTo(cx, cy);
            else ctx.lineTo(cx, cy);
          });
          ctx.closePath();
          ctx.stroke();
        }
      }

      animFrame = requestAnimationFrame(render);
    };

    render();
    return () => cancelAnimationFrame(animFrame);
  }, [showBboxes, videoFilter]);

  return (
    <div className="space-y-7 sm:space-y-8 pb-8">
      
      {/* 1. Header Banner */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className={`text-2xl sm:text-3xl font-extrabold flex items-center gap-2.5 ${isLight ? 'text-slate-900' : 'text-white'}`}>
            Rover Flight Telemetry & Remote Control
            <Cpu className="h-6 w-6 text-blue-500" />
          </h1>
          <p className={`text-xs sm:text-sm mt-1 ${isLight ? 'text-slate-600' : 'text-slate-400'}`}>
            Real-time chassis navigation, optical pan-tilt video feed, thermal sensors, and drive commands.
          </p>
        </div>

        {/* Quick Mode Status pill */}
        <div className="flex items-center gap-3">
          <div className={`px-3.5 py-1.5 rounded-xl border text-xs font-mono font-bold flex items-center gap-2 shadow-sm ${
            rover.manualMode 
              ? 'bg-amber-500/10 border-amber-500/40 text-amber-600 dark:text-amber-400' 
              : 'bg-blue-500/10 border-blue-500/30 text-blue-700 dark:text-cyan-400'
          }`}>
            <span className="h-2 w-2 rounded-full bg-current animate-ping" />
            <span>MODE: {rover.manualMode ? 'MANUAL PILOT' : 'AUTONOMOUS PATROL'}</span>
          </div>
        </div>
      </div>

      {/* 2. Main Grid Viewport & Telemetry Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8">
        
        {/* LEFT COLUMN: Live Camera Feed Viewport (8 cols) */}
        <div className="lg:col-span-8 space-y-6">
          
          <GlassCard theme={theme} className="p-5 overflow-hidden">
            {/* Viewport Top Bar */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
              <div className="flex items-center gap-2">
                <Video className="h-4.5 w-4.5 text-blue-500" />
                <span className={`text-xs font-mono font-bold uppercase tracking-wider ${isLight ? 'text-slate-900' : 'text-slate-200'}`}>
                  OPTICAL FLIGHT CAMERA STREAM (CAM_ROV_01)
                </span>
              </div>

              {/* Viewport Filter Buttons */}
              <div className={`flex p-1 rounded-xl border text-xs shadow-inner ${
                isLight ? 'bg-slate-100 border-slate-300' : 'bg-slate-900 border-blue-900/30'
              }`}>
                <button
                  onClick={() => setVideoFilter('normal')}
                  className={`px-2.5 py-1 rounded-lg font-mono text-[11px] font-bold transition-all cursor-pointer ${
                    videoFilter === 'normal' 
                      ? 'bg-blue-600 text-white shadow-sm' 
                      : isLight ? 'text-slate-600 hover:text-slate-900' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  NORMAL
                </button>
                <button
                  onClick={() => setVideoFilter('infrared')}
                  className={`px-2.5 py-1 rounded-lg font-mono text-[11px] font-bold transition-all cursor-pointer ${
                    videoFilter === 'infrared' 
                      ? 'bg-rose-600 text-white shadow-sm' 
                      : isLight ? 'text-slate-600 hover:text-slate-900' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  THERMAL
                </button>
                <button
                  onClick={() => setVideoFilter('wireframe')}
                  className={`px-2.5 py-1 rounded-lg font-mono text-[11px] font-bold transition-all cursor-pointer ${
                    videoFilter === 'wireframe' 
                      ? 'bg-cyan-600 text-white shadow-sm' 
                      : isLight ? 'text-slate-600 hover:text-slate-900' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  GRID
                </button>
              </div>
            </div>

            {/* Video Viewport Container (4:3 to match the 640x480 webcam) */}
            <div className="relative aspect-[4/3] w-full rounded-2xl overflow-hidden border border-slate-800 bg-[#090d16] shadow-2xl">

              {/* Live MJPEG feed from the Pi */}
              {streamSrc && (
                <img
                  key={retryKey}
                  ref={imgRef}
                  src={streamSrc}
                  alt="Live rover camera feed"
                  onLoad={(e) => {
                    setResolution({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight });
                    setStreamStatus('live');
                  }}
                  onError={() => {
                    setStreamStatus('offline');
                    setResolution(null);
                  }}
                  className={`absolute inset-0 w-full h-full object-contain transition-opacity duration-300 ${
                    streamStatus === 'live' ? 'opacity-100' : 'opacity-0'
                  }`}
                  style={{ filter: imageFilter }}
                />
              )}

              {/* Overlay for filter effects and detection boxes */}
              <canvas 
                ref={canvasRef} 
                width={640} 
                height={480} 
                className="absolute inset-0 w-full h-full block pointer-events-none"
              />

              {/* No-signal / connecting states */}
              {streamStatus !== 'live' && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-400 text-xs font-mono text-center px-6">
                  {streamStatus === 'connecting' && (
                    <>
                      <Loader2 className="h-6 w-6 animate-spin text-blue-500" />
                      <span>Connecting to CAM_ROV_01…</span>
                    </>
                  )}
                  {streamStatus === 'offline' && (
                    <>
                      <VideoOff className="h-6 w-6 text-rose-500" />
                      <span>No signal from the rover camera. Retrying in {RETRY_DELAY_MS / 1000}s.</span>
                      <span className="opacity-60">Check that stream_server.py is running on the Pi.</span>
                    </>
                  )}
                  {streamStatus === 'unconfigured' && (
                    <>
                      <VideoOff className="h-6 w-6 text-amber-500" />
                      <span>Stream address not set.</span>
                      <span className="opacity-60">Add VITE_ROVER_STREAM_URL to the frontend .env and restart the dev server.</span>
                    </>
                  )}
                </div>
              )}

              {/* Viewport Floating HUD Overlays */}
              <div className="absolute top-3 left-3 flex items-center gap-2 px-2.5 py-1 rounded-lg bg-black/75 backdrop-blur-md border border-white/15 text-white text-[10px] font-mono shadow-md">
                <span className={`h-2 w-2 rounded-full ${
                  streamStatus === 'live' ? 'bg-rose-500 animate-ping' :
                  streamStatus === 'connecting' ? 'bg-amber-400 animate-pulse' : 'bg-slate-500'
                }`} />
                <span>{streamStatus === 'live' ? 'LIVE FEED' : streamStatus === 'connecting' ? 'CONNECTING' : 'OFFLINE'}</span>
                {resolution && (
                  <>
                    <span className="opacity-40">|</span>
                    <span>{resolution.w}×{resolution.h}</span>
                  </>
                )}
              </div>

              {/* Entry verification status from the Pi */}
              {streamStatus === 'live' && verification && (
                <div className="absolute top-12 left-1/2 -translate-x-1/2 w-[calc(100%-1.5rem)] max-w-md">
                  <div className={`px-4 py-2.5 rounded-xl border backdrop-blur-md shadow-lg text-center ${
                    VERIFY_STYLES[verification.state] || VERIFY_ERROR_STYLE
                  }`}>
                    <div className="flex items-center justify-center gap-2 text-sm font-extrabold">
                      {(verification.state === 'verified' || verification.state === 'already_verified') && (
                        <CheckCircle className="h-4 w-4 shrink-0" />
                      )}
                      {['unauthorized', 'not_found', 'lookup_error', 'no_embedding', 'save_error'].includes(verification.state) && (
                        <AlertTriangle className="h-4 w-4 shrink-0" />
                      )}
                      <span>{verification.message}</span>
                    </div>
                    {verification.student_id && (
                      <div className="mt-1 text-[11px] font-mono opacity-80">
                        {verification.hall_ticket ? `Hall ticket ${verification.hall_ticket}` : `ID ${verification.student_id}`}
                        {verification.similarity != null && ` | similarity ${verification.similarity.toFixed(2)}`}
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Bottom Control Overlay inside Video */}
              <div className="absolute bottom-3 left-3 right-3 flex items-center justify-between px-3 py-2 rounded-xl bg-black/75 backdrop-blur-md border border-white/15 text-white text-xs font-mono shadow-md">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="truncate">PATROL AISLE: LH-302 ROW B</span>
                  <span className="flex items-center gap-1.5 shrink-0 text-[10px]">
                    <span className={`h-1.5 w-1.5 rounded-full ${
                      aiStatus === 'live' ? 'bg-emerald-400' : aiStatus === 'connecting' ? 'bg-amber-400 animate-pulse' : 'bg-rose-500'
                    }`} />
                    {aiStatus === 'live'
                      ? `AI: ${detectionCounts.faces} face${detectionCounts.faces === 1 ? '' : 's'}, ${detectionCounts.devices} device${detectionCounts.devices === 1 ? '' : 's'}`
                      : aiStatus === 'connecting' ? 'AI: starting' : 'AI: offline'}
                  </span>
                </div>
                <button
                  onClick={() => setShowBboxes(!showBboxes)}
                  className={`px-2.5 py-1 rounded text-[10px] font-bold transition-all cursor-pointer ${
                    showBboxes ? 'bg-cyan-500 text-slate-950 font-black' : 'bg-slate-800 text-slate-300'
                  }`}
                >
                  {showBboxes ? 'AI OVERLAY: ON' : 'AI OVERLAY: OFF'}
                </button>
              </div>
            </div>
          </GlassCard>

          {/* Drive & Pilot Commands Section */}
          <GlassCard theme={theme} className="p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <h3 className={`text-xs font-bold font-mono uppercase tracking-wider flex items-center gap-2 ${
                isLight ? 'text-slate-800' : 'text-slate-300'
              }`}>
                <Gauge className="h-4 w-4 text-blue-500" />
                Chassis Drive & Navigation Controller
              </h3>
              {!canControl && (
                <span className="text-[10px] font-mono font-bold px-2.5 py-0.5 rounded-full bg-amber-500/10 border border-amber-500/30 text-amber-500">
                  READ-ONLY: Operator / Admin required to drive
                </span>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-6">
              
              {/* D-Pad Controller Container */}
              <div className={`md:col-span-5 flex flex-col items-center justify-center p-5 rounded-2xl border shadow-sm ${
                isLight ? 'bg-slate-50 border-slate-200' : 'bg-slate-950/40 border-blue-900/20'
              }`}>
                <span className={`text-[10px] font-mono font-bold uppercase tracking-wider mb-3.5 ${
                  isLight ? 'text-slate-800' : 'text-slate-400'
                }`}>MANUAL JOYSTICK D-PAD</span>
                
                <div className="grid grid-cols-3 gap-2.5 w-44">
                  <div />
                  <button 
                    disabled={!canControl}
                    onClick={() => canControl && onSendCommand('fwd')}
                    className={`h-11 rounded-xl border flex items-center justify-center transition-all shadow-sm ${
                      !canControl
                        ? 'opacity-40 cursor-not-allowed bg-slate-900 border-slate-800 text-slate-500'
                        : isLight 
                        ? 'bg-white border-slate-300 text-slate-900 hover:bg-blue-50 hover:border-blue-400 font-extrabold cursor-pointer' 
                        : 'bg-slate-900 border-blue-900/30 text-white hover:border-cyan-400 hover:bg-slate-800 cursor-pointer'
                    }`}
                    title={canControl ? "Move Forward" : "Read-only access"}
                  >
                    <ArrowUp className="h-5 w-5" />
                  </button>
                  <div />

                  <button 
                    disabled={!canControl}
                    onClick={() => canControl && onSendCommand('left')}
                    className={`h-11 rounded-xl border flex items-center justify-center transition-all shadow-sm ${
                      !canControl
                        ? 'opacity-40 cursor-not-allowed bg-slate-900 border-slate-800 text-slate-500'
                        : isLight 
                        ? 'bg-white border-slate-300 text-slate-900 hover:bg-blue-50 hover:border-blue-400 font-extrabold cursor-pointer' 
                        : 'bg-slate-900 border-blue-900/30 text-white hover:border-cyan-400 hover:bg-slate-800 cursor-pointer'
                    }`}
                    title={canControl ? "Steer Left" : "Read-only access"}
                  >
                    <ArrowLeft className="h-5 w-5" />
                  </button>
                  <button 
                    disabled={!canControl}
                    onClick={() => canControl && onSendCommand('stop')}
                    className={`h-11 rounded-xl border flex items-center justify-center font-bold text-xs transition-all shadow-sm ${
                      !canControl
                        ? 'opacity-40 cursor-not-allowed bg-rose-500/5 border-rose-500/10 text-rose-400/40'
                        : 'bg-rose-500/10 border-rose-500/30 text-rose-600 dark:text-rose-400 hover:bg-rose-500/20 cursor-pointer'
                    }`}
                    title={canControl ? "Stop Drive Motors" : "Read-only access"}
                  >
                    STOP
                  </button>
                  <button 
                    disabled={!canControl}
                    onClick={() => canControl && onSendCommand('right')}
                    className={`h-11 rounded-xl border flex items-center justify-center transition-all shadow-sm ${
                      !canControl
                        ? 'opacity-40 cursor-not-allowed bg-slate-900 border-slate-800 text-slate-500'
                        : isLight 
                        ? 'bg-white border-slate-300 text-slate-900 hover:bg-blue-50 hover:border-blue-400 font-extrabold cursor-pointer' 
                        : 'bg-slate-900 border-blue-900/30 text-white hover:border-cyan-400 hover:bg-slate-800 cursor-pointer'
                    }`}
                    title={canControl ? "Steer Right" : "Read-only access"}
                  >
                    <ArrowRight className="h-5 w-5" />
                  </button>

                  <div />
                  <button 
                    disabled={!canControl}
                    onClick={() => canControl && onSendCommand('bwd')}
                    className={`h-11 rounded-xl border flex items-center justify-center transition-all shadow-sm ${
                      !canControl
                        ? 'opacity-40 cursor-not-allowed bg-slate-900 border-slate-800 text-slate-500'
                        : isLight 
                        ? 'bg-white border-slate-300 text-slate-900 hover:bg-blue-50 hover:border-blue-400 font-extrabold cursor-pointer' 
                        : 'bg-slate-900 border-blue-900/30 text-white hover:border-cyan-400 hover:bg-slate-800 cursor-pointer'
                    }`}
                    title={canControl ? "Move Backward" : "Read-only access"}
                  >
                    <ArrowDown className="h-5 w-5" />
                  </button>
                  <div />
                </div>
              </div>

              {/* Auxiliary Quick Commands */}
              <div className="md:col-span-7 flex flex-col justify-between space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <button
                    disabled={!canControl}
                    onClick={() => canControl && onSendCommand('home')}
                    className={`p-3.5 rounded-2xl border text-left text-xs transition-all flex items-center gap-3 shadow-sm ${
                      !canControl
                        ? 'opacity-40 cursor-not-allowed bg-slate-900 border-white/5'
                        : isLight 
                        ? 'bg-white border-slate-300 hover:border-blue-400 hover:bg-blue-50/50 cursor-pointer' 
                        : 'bg-slate-900 border-white/5 hover:border-blue-500/40 hover:bg-slate-800 cursor-pointer'
                    }`}
                  >
                    <Anchor className="h-5 w-5 text-blue-600" />
                    <div>
                      <span className={`block font-extrabold ${isLight ? 'text-slate-900' : 'text-white'}`}>Dock Station</span>
                      <span className={`block text-[10px] ${isLight ? 'text-slate-600' : 'text-slate-400'}`}>Auto Home Alignment</span>
                    </div>
                  </button>

                  <button
                    disabled={!canControl}
                    onClick={() => canControl && onSendCommand('stop')}
                    className={`p-3.5 rounded-2xl border text-left text-xs transition-all flex items-center gap-3 shadow-sm ${
                      !canControl
                        ? 'opacity-40 cursor-not-allowed bg-slate-900 border-white/5'
                        : isLight 
                        ? 'bg-white border-slate-300 hover:border-amber-400 hover:bg-amber-50/50 cursor-pointer' 
                        : 'bg-slate-900 border-white/5 hover:border-blue-500/40 hover:bg-slate-800 cursor-pointer'
                    }`}
                  >
                    <Hand className="h-5 w-5 text-amber-500" />
                    <div>
                      <span className={`block font-extrabold ${isLight ? 'text-slate-900' : 'text-white'}`}>Soft Lock</span>
                      <span className={`block text-[10px] ${isLight ? 'text-slate-600' : 'text-slate-400'}`}>Brakes Engagement</span>
                    </div>
                  </button>
                </div>

                {/* BIG RED EMERGENCY BUTTON */}
                <button
                  disabled={!canControl}
                  onClick={() => canControl && onSendCommand('estop')}
                  className={`w-full py-4 px-6 rounded-2xl text-white border flex items-center justify-center gap-3 shadow-lg active:translate-y-px transition-all font-sans ${
                    !canControl
                      ? 'opacity-40 cursor-not-allowed bg-rose-950 border-rose-900/40'
                      : 'bg-rose-600 hover:bg-rose-500 border-rose-500/30 shadow-rose-600/20 cursor-pointer'
                  }`}
                >
                  <AlertTriangle className="h-5 w-5 animate-bounce" />
                  <div className="text-left">
                    <span className="block text-sm font-extrabold tracking-wider uppercase leading-none">EMERGENCY E-STOP</span>
                    <span className="block text-[10px] text-rose-100 mt-1">Disengages drive motors & locks magnetic chassis brakes</span>
                  </div>
                </button>
              </div>

            </div>
          </GlassCard>

        </div>

        {/* RIGHT COLUMN: Rover Telemetry Cards & Map (4 cols) */}
        <div className="lg:col-span-4 space-y-6">
          
          {/* A. Vector Mini Map */}
          <GlassCard theme={theme} className="p-5">
            <h3 className={`text-xs font-bold font-mono uppercase tracking-wider mb-3.5 ${isLight ? 'text-slate-800' : 'text-slate-400'}`}>
              ROOM LAYOUT RADAR (LH-302)
            </h3>
            
            <div className={`relative aspect-square w-full rounded-2xl border overflow-hidden p-4 shadow-sm ${
              isLight ? 'bg-slate-50 border-slate-300' : 'bg-slate-950 border-slate-800'
            }`}>
              {/* Neutral grid overlay */}
              <div className="absolute inset-0 opacity-5 border border-slate-700 pointer-events-none" />
              
              <div className={`absolute inset-4 rounded-xl border flex flex-col justify-between p-2 pointer-events-none ${
                isLight ? 'border-blue-400/40' : 'border-blue-500/20'
              }`}>
                <div className="text-[9px] font-mono text-blue-600 font-extrabold uppercase">PROCTOR STATION</div>
                <div className="text-[9px] font-mono text-blue-600 font-extrabold text-right uppercase">ENTRANCE GATE</div>
              </div>

              {/* ACTIVE BLIP FOR ROVER */}
              <div 
                className="absolute h-5 w-5 -ml-2.5 -mt-2.5 transition-all duration-1000 ease-out z-20"
                style={{ left: `${rover.posX}%`, top: `${rover.posY}%` }}
              >
                <div className="absolute inset-0 rounded-full bg-blue-500 animate-ping opacity-40" />
                <div className="absolute inset-0.5 rounded-full bg-blue-600 border-2 border-white flex items-center justify-center shadow-md">
                  <span className="h-1.5 w-1.5 rounded-full bg-white" />
                </div>
              </div>

            </div>
            
            <div className={`mt-3.5 flex justify-between text-[11px] font-mono p-2.5 rounded-xl border ${
              isLight ? 'bg-slate-50 border-slate-200 text-slate-800' : 'bg-slate-900/60 border-slate-800 text-slate-400'
            }`}>
              <span>POS: (X: {rover.posX}, Y: {rover.posY})</span>
              <span className="font-bold text-blue-600 dark:text-blue-400">FLOOR: {rover.floor}F</span>
            </div>
          </GlassCard>

          {/* B. Rover Status Card */}
          <GlassCard theme={theme} className="p-5 space-y-4">
            <h3 className={`text-xs font-bold font-mono uppercase tracking-wider ${isLight ? 'text-slate-800' : 'text-slate-400'}`}>
              TELEMETRY HARDWARE STATUS
            </h3>
            
            <div className="space-y-3 text-xs">
              
              <div className={`flex items-center justify-between py-2 border-b ${isLight ? 'border-slate-200' : 'border-blue-900/20'}`}>
                <span className={isLight ? 'text-slate-700 font-bold' : 'text-slate-400'}>Power reserves</span>
                <div className="flex items-center gap-1.5 font-extrabold font-mono">
                  <Battery className={`h-4 w-4 ${rover.battery < 20 ? 'text-rose-500 animate-pulse' : 'text-emerald-500'}`} />
                  <span className={isLight ? 'text-slate-900' : 'text-white'}>{rover.battery}%</span>
                </div>
              </div>

              <div className={`flex items-center justify-between py-2 border-b ${isLight ? 'border-slate-200' : 'border-blue-900/20'}`}>
                <span className={isLight ? 'text-slate-700 font-bold' : 'text-slate-400'}>Telemetry Link</span>
                <div className="flex items-center gap-1.5 font-extrabold font-mono text-cyan-600 dark:text-cyan-400">
                  <Signal className="h-4 w-4 text-cyan-500" />
                  <span>{rover.wifiStatus}</span>
                </div>
              </div>

              <div className={`flex items-center justify-between py-2 border-b ${isLight ? 'border-slate-200' : 'border-blue-900/20'}`}>
                <span className={isLight ? 'text-slate-700 font-bold' : 'text-slate-400'}>Camera Array</span>
                <span className={`font-extrabold font-mono ${
                  streamStatus === 'live'
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : streamStatus === 'connecting'
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-rose-600 dark:text-rose-400'
                }`}>
                  {streamStatus === 'live' ? 'ONLINE' : streamStatus === 'connecting' ? 'CONNECTING' : 'OFFLINE'}
                </span>
              </div>

              <div className={`flex items-center justify-between py-2 border-b ${isLight ? 'border-slate-200' : 'border-blue-900/20'}`}>
                <span className={isLight ? 'text-slate-700 font-bold' : 'text-slate-400'}>Thermal CPU Temp</span>
                <div className="flex items-center gap-1.5 font-mono font-extrabold">
                  <Thermometer className="h-4 w-4 text-amber-500" />
                  <span className={isLight ? 'text-slate-900' : 'text-white'}>{rover.temperature} °C</span>
                </div>
              </div>

              <div className={`flex items-center justify-between py-2 border-b ${isLight ? 'border-slate-200' : 'border-blue-900/20'}`}>
                <span className={isLight ? 'text-slate-700 font-bold' : 'text-slate-400'}>Storage Index</span>
                <div className="flex items-center gap-1.5 font-mono font-extrabold">
                  <HardDrive className="h-4 w-4 text-blue-500" />
                  <span className={isLight ? 'text-slate-900' : 'text-white'}>{Number(rover.storageUsed || 0).toFixed(0)} / {rover.storageTotal} GB</span>
                </div>
              </div>

              <div className={`flex items-center justify-between py-2 border-b ${isLight ? 'border-slate-200' : 'border-blue-900/20'}`}>
                <span className={isLight ? 'text-slate-700 font-bold' : 'text-slate-400'}>Chassis Controller</span>
                <span className="font-extrabold font-mono text-blue-600 dark:text-cyan-400">{rover.motorStatus}</span>
              </div>

              <div className="flex items-center justify-between py-2">
                <span className={isLight ? 'text-slate-700 font-bold' : 'text-slate-400'}>Est. Battery Life</span>
                <div className="flex items-center gap-1 font-mono font-extrabold">
                  <Clock className="h-4 w-4 text-slate-400" />
                  <span className={isLight ? 'text-slate-900' : 'text-white'}>{rover.estimatedTimeRemaining} min</span>
                </div>
              </div>

            </div>
          </GlassCard>

        </div>

      </div>

    </div>
  );
}