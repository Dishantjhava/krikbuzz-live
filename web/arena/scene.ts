import * as T from 'three';
import type { Ball } from '../../shared/cricket';
import { ground } from './ground';
import { players } from './players';
import { duration, ease, release, shot } from './motion';

import { director } from './director';
export type Camera = 'Broadcast' | 'Side on' | 'Aerial' | 'Director';
export function createScene(canvas: HTMLCanvasElement) {
  const renderer = new T.WebGLRenderer({
    canvas,
    antialias: true,
    alpha: false,
    powerPreference: 'low-power',
  });
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(30, 2, 0.07, 250);
  ground(scene);
  const pose = players(scene);
  const ball = new T.Mesh(
    new T.SphereGeometry(0.092, 16, 12),
    new T.MeshBasicMaterial({ color: 0xffffff }),
  );
  const shadow = new T.Mesh(
    new T.CircleGeometry(0.14, 14),
    new T.MeshBasicMaterial({ color: 0x09240d, transparent: true, opacity: 0.52 }),
  );
  shadow.rotation.x = -Math.PI / 2;
  const tracer = new T.InstancedMesh(
    new T.CylinderGeometry(1, 1, 1, 6),
    new T.MeshBasicMaterial(),
    90,
  );
  tracer.frustumCulled = false;
  const stamp = new T.Object3D(),
    tint = new T.Color(),
    white = new T.Color(0xffffff);
  const up = new T.Vector3(0, 1, 0);
  const from = new T.Vector3(),
    to = new T.Vector3();
  scene.add(ball, shadow, tracer);
  function draw(event: Ball, time: number, view: Camera, quality = 1) {
    const w = canvas.clientWidth,
      h = canvas.clientHeight;
    if (!w || !h) return;
    const scale = Math.min(1.5, devicePixelRatio, 1440 / w) * quality;
    const width = Math.round(w * scale),
      height = Math.round(h * scale);
    if (canvas.width !== width || canvas.height !== height) renderer.setSize(width, height, false);
    const path = shot(event);
    const [x, y, z] = pose(event, time, path);
    const contact = path.impact;
    const followShot = path.caught || (path.struck && event.runs > 0);
    const cut = view === 'Broadcast' && followShot && time > contact + 0.12;
    const end = path.at(duration);
    camera.aspect = w / h;
    if (view === 'Director') {
      const lens = director(event.seq, path, time, [x, y, z]);
      camera.position.set(...lens.eye);
      camera.lookAt(...lens.aim);
      camera.fov = Math.max(lens.fov, 29 / camera.aspect);
    } else if (view === 'Aerial') {
      camera.position.set(end[0] * 0.35, viewHeight(), 40);
      camera.lookAt(end[0] * 0.41, 0, end[2] * 0.4 - 5);
      camera.fov = 45;
    } else if (view === 'Side on' && time > contact && followShot) {
      camera.position.set(29 + x, 5, z + 10);
      camera.lookAt(x, y + 1, z);
      camera.fov = 28;
    } else if (view === 'Side on') {
      camera.position.set(29, 4, 2);
      camera.lookAt(0, 1, Math.min(1, Math.max(-6, z * 0.49)));
      camera.fov = Math.max(27, 54 / camera.aspect);
    } else if (cut) {
      // Track across the flight so a lofted shot reads as an arc.
      const u = ease((time - contact) / (duration - contact));
      const sx = Math.sin(path.angle),
        sz = Math.cos(path.angle);
      const reach = event.runs >= 4 ? 36 : 19;
      const follow = path.distance * (0.12 + u * 0.43);
      camera.position.set(sx * follow + sz * reach, 7 + u * 4, -8.5 + sz * follow - sx * reach);
      const lead = event.runs >= 4 ? 0.88 : 0.96;
      camera.lookAt(x * lead, y * 0.68 + 2, (z + 8.5) * lead - 8.5);
      camera.fov = event.runs >= 4 ? 37 : 26;
    } else if (path.method && !path.caught && time > contact - 0.15) {
      camera.position.set(5.3, 1.85, -5.8);
      camera.lookAt(0, 0.86, -9.72);
      camera.fov = 32;
    } else {
      camera.position.set(5.65, 3.26, 26.65);
      camera.lookAt(-0.35, 1.91, 2.2);
      camera.fov = 27;
    }
    function viewHeight() {
      return Math.max(49, (Math.abs(end[0]) * 1.6) / camera.aspect + 10);
    }
    camera.updateProjectionMatrix();
    ball.position.set(x, y, z);
    const size = Math.max(1, camera.position.distanceTo(ball.position) / 19);
    ball.scale.setScalar(size);
    shadow.position.set(x, 0.032, z);
    shadow.scale.setScalar(size);
    tracer.count = 0;
    const begin = Math.max(
      cut ? contact : release,
      time - (view === 'Aerial' ? duration : cut ? 1.1 : 0.29),
    );
    const segments = Math.round(90 * quality);
    if (time > begin) {
      from.set(...path.at(begin));
      for (let i = 0; i < segments; i++) {
        const f = i / segments;
        to.set(...path.at(begin + ((i + 1) / segments) * (time - begin)));
        const width = (0.008 + f * 0.038) * size;
        stamp.position.lerpVectors(from, to, 0.5);
        stamp.scale.set(width, from.distanceTo(to) + 0.004, width);
        stamp.quaternion.setFromUnitVectors(up, from.subVectors(to, from).normalize());
        from.copy(to);
        stamp.updateMatrix();
        tracer.setMatrixAt(i, stamp.matrix);
        tracer.setColorAt(
          i,
          tint.setHex(event.outcome === 'W' ? 0xff4760 : 0xffdb47).lerp(white, f * f),
        );
        tracer.count++;
      }
    }
    tracer.instanceMatrix.needsUpdate = true;
    if (tracer.instanceColor) tracer.instanceColor.needsUpdate = true;
    renderer.render(scene, camera);
  }
  return {
    draw,
    dispose() {
      scene.traverse((obj) => {
        if (obj instanceof T.Mesh || obj instanceof T.Sprite) {
          if (obj instanceof T.InstancedMesh) obj.dispose();
          if (obj instanceof T.Mesh) obj.geometry.dispose();
          obj.material.map?.dispose();
          obj.material.dispose();
        }
      });
      renderer.dispose();
      renderer.forceContextLoss();
    },
  };
}
