window.look = { yaw: 0, pitch: 0, shots: [], steps: 0, locked: false, wide: innerWidth };
const view = document.getElementById("view");
const keys = new Set();
addEventListener("keydown", (e) => keys.add(e.code));
addEventListener("keyup", (e) => keys.delete(e.code));
document.addEventListener("pointerlockchange", () => { window.look.locked = document.pointerLockElement === view; });
document.addEventListener("mousemove", (e) => {
    if (window.look.locked) { window.look.yaw += e.movementX; window.look.pitch += e.movementY; }
});
view.addEventListener("mousedown", () => {
    if (window.look.locked) { window.look.shots.push([window.look.yaw, window.look.pitch]); } else { view.requestPointerLock(); }
});
(function frame() { if (keys.has("KeyW")) { window.look.steps++; } requestAnimationFrame(frame); })();
