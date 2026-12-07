'use strict';

(() => {
  const VERSION = '0.10.21';
  const BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${VERSION}`;
  const MODEL = 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float32/1/efficientdet_lite0.tflite';
  const start = document.getElementById('camera-start');
  const stop = document.getElementById('camera-stop');
  const status = document.getElementById('camera-status');
  const video = document.getElementById('camera-video');
  const overlay = document.getElementById('camera-overlay');
  const preview = document.querySelector('.camera-preview');
  let stream = null, detector = null, frame = null, generation = 0;

  function stopCamera(message = 'Camera is off.') {
    generation++;
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    if (stream) stream.getTracks().forEach(track => track.stop());
    stream = null;
    video.srcObject = null;
    if (detector) detector.close();
    detector = null;
    overlay.getContext('2d').clearRect(0, 0, overlay.width, overlay.height);
    preview.hidden = true;
    start.disabled = false;
    stop.disabled = true;
    status.textContent = message;
  }

  start.addEventListener('click', async () => {
    const current = ++generation;
    start.disabled = true;
    stop.disabled = false;
    status.textContent = 'Loading detection software and model…';
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera access requires a supported browser and localhost or HTTPS.');
      const { FilesetResolver, ObjectDetector } = await import(`${BASE}/vision_bundle.mjs`);
      const vision = await FilesetResolver.forVisionTasks(`${BASE}/wasm`);
      const loadedDetector = await ObjectDetector.createFromOptions(vision, {
        baseOptions: { modelAssetPath: MODEL }, runningMode: 'VIDEO', scoreThreshold: 0.5,
        categoryAllowlist: ['person'], maxResults: 5
      });
      if (current !== generation) { loadedDetector.close(); return; }
      detector = loadedDetector;
      status.textContent = 'Allow camera access in your browser.';
      const loadedStream = await navigator.mediaDevices.getUserMedia({video: {width: {ideal: 640}, height: {ideal: 480}}, audio: false});
      if (current !== generation) { loadedStream.getTracks().forEach(track => track.stop()); return; }
      stream = loadedStream;
      stream.getVideoTracks()[0].addEventListener('ended', () => {
        if (current === generation) stopCamera('Camera disconnected.');
      });
      video.srcObject = stream;
      await video.play();
      if (current !== generation) return;
      preview.hidden = false;
      status.textContent = 'Camera on. Looking for a person…';
      let previousTime = -1, lastRun = 0;
      function loop(now) {
        if (current !== generation) return;
        try {
          if (video.readyState >= 2 && video.currentTime !== previousTime && now - lastRun >= 250) {
            previousTime = video.currentTime;
            lastRun = now;
            const results = detector.detectForVideo(video, now).detections;
            overlay.width = video.videoWidth;
            overlay.height = video.videoHeight;
            const ctx = overlay.getContext('2d');
            ctx.clearRect(0, 0, overlay.width, overlay.height);
            ctx.strokeStyle = '#b8e9c2'; ctx.lineWidth = 4;
            ctx.fillStyle = '#b8e9c2'; ctx.font = 'bold 18px sans-serif';
            for (const item of results) {
              const box = item.boundingBox;
              if (!box) continue;
              ctx.strokeRect(box.originX, box.originY, box.width, box.height);
              ctx.fillText(`Person ${Math.round(item.categories[0].score * 100)}%`, box.originX + 4, Math.max(20, box.originY - 6));
            }
            status.textContent = results.length ? `Person detected (${results.length} in view).` : 'No person detected in view.';
          }
          frame = requestAnimationFrame(loop);
        } catch (error) { stopCamera(`Detection stopped: ${error.message}`); }
      }
      frame = requestAnimationFrame(loop);
    } catch (error) {
      if (current === generation) stopCamera(`Camera could not start: ${error.message}. Check camera permission and internet access.`);
    }
  });
  stop.addEventListener('click', () => stopCamera());
  document.addEventListener('desk-disconnect', () => stopCamera());
  window.addEventListener('pagehide', () => stopCamera());
})();
