import * as T from 'three';

function paint(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  draw(canvas.getContext('2d', { willReadFrequently: true })!);
  const tex = new T.CanvasTexture(canvas);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = 2;
  return tex;
}

export function ground(scene: T.Scene) {
  let seed = 71;
  const rand = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296;
  const grass = paint(2048, 2048, (c) => {
    c.fillStyle = '#439447';
    c.fillRect(0, 0, 2048, 2048);
    c.translate(1024, 1024);
    for (let r = 100; r < 1200; r += 150) {
      c.beginPath();
      c.arc(0, 0, r, 0, 2 * Math.PI);
      c.lineWidth = 75;
      c.strokeStyle = '#17663650';
      c.stroke();
    }
    for (let i = 0; i < 70000; i++) {
      c.fillStyle = rand() > 0.5 ? '#ddf18130' : '#14321226';
      c.fillRect(rand() * 2048 - 1024, rand() * 2048 - 1024, 1 + rand() * 4, 2);
    }
    const light = c.createRadialGradient(0, 0, 0, 0, 0, 1100);
    light.addColorStop(0, '#bbd84029');
    light.addColorStop(1, '#001d3799');
    c.fillStyle = light;
    c.fillRect(-1024, -1024, 2048, 2048);
    c.strokeStyle = '#ffffffce';
    c.lineWidth = 3;
    c.setLineDash([14, 21]);
    c.beginPath();
    c.arc(0, 0, 396, 0, 2 * Math.PI);
    c.stroke();
    c.setLineDash([]);
    c.lineWidth = 5;
    c.beginPath();
    c.arc(0, 0, 880, 0, 2 * Math.PI);
    c.stroke();
  });
  const pitch = paint(512, 2048, (c) => {
    c.fillStyle = '#cead74';
    c.fillRect(0, 0, 512, 2048);
    for (let i = 0; i < 17000; i++) {
      const x = rand() * 512,
        y = rand() * 2048;
      c.fillStyle = rand() > 0.48 ? '#77462230' : '#fff5c531';
      c.fillRect(x, y, rand() * 5, rand() * 14);
    }
    for (let i = 0; i < 420; i++) {
      c.fillStyle = '#76421b1c';
      c.beginPath();
      c.ellipse(210 + rand() * 100, rand() * 2048, rand() * 10, rand() * 14, 0, 0, 2 * Math.PI);
      c.fill();
    }
    c.scale(512 / 4.8, 2048 / 25);
    for (let i = 0; i < 2; i++) {
      c.fillStyle = 'white';
      c.fillRect(0.18, 3.62, 4.44, 0.065);
      c.fillRect(1.04, 2.44, 2.72, 0.055);
      for (const x of [1.04, 3.7]) c.fillRect(x, 0.42, 0.05, 3.24);
      c.translate(4.8, 25);
      c.rotate(Math.PI);
    }
  });
  function plane(map: T.Texture, w: number, h: number, y: number) {
    const mesh = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ map }));
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.y = y;
    scene.add(mesh);
  }
  plane(grass, 144, 144, 0);
  plane(pitch, 4.8, 25, 0.012);
  const crowd = paint(2048, 512, (c) => {
    c.fillStyle = '#071432';
    c.fillRect(0, 0, 2048, 512);
    for (let j = 0; j < 3; j++) {
      const top = j * 166 + 14;
      for (let row = 0; row < 11; row++) {
        for (let i = 0; i < 250; i++) {
          const x = i * 8.2 + rand() * 3;
          if (i % 32 < 2) continue;
          const y = top + row * 10 + rand() * 6;
          c.fillStyle = [
            '#2876da',
            '#447dcd',
            '#b9d6fa',
            '#f6c350',
            '#0d3271',
            '#ee6755',
            '#3760ab',
          ][Math.floor(rand() * 7)]!;
          c.globalAlpha = 0.24 + rand() * 0.65;
          c.fillRect(x, y, 6, 8);
          c.fillRect(x + 1, y - 4, 4, 4);
          c.globalAlpha = 1;
          if (rand() < 0.009) {
            c.fillStyle = 'white';
            c.fillRect(x, y, 4, 4);
          }
        }
      }
      c.fillStyle = j === 1 ? '#2357da' : '#133574';
      c.fillRect(0, top + 112, 2048, 33);
      c.fillStyle = '#76d9ff';
      c.fillRect(0, top + 112, 2048, 2);
      c.font = 'italic 900 21px sans-serif';
      for (let x = 0; x < 2048; x += 256) {
        c.fillStyle = 'white';
        c.fillText('Krikbuzz', x + 38, top + 137);
        c.fillStyle = '#ff3552';
        c.fillRect(x + 145, top + 117, 60, 23);
        c.fillStyle = 'white';
        c.font = 'italic bold 17px sans-serif';
        c.fillText('LIVE', x + 154, top + 135);
        c.font = 'italic 900 21px sans-serif';
      }
      c.fillStyle = '#6385ac';
      c.fillRect(0, top, 2048, 3);
    }
  });
  crowd.wrapS = T.RepeatWrapping;
  crowd.repeat.x = -7;
  scene.add(
    new T.Mesh(
      new T.CylinderGeometry(87, 64, 18, 128, 1, true).translate(0, 8.9, 0),
      new T.MeshBasicMaterial({ map: crowd, side: T.BackSide }),
    ),
  );
  const sky = paint(8, 256, (c) => {
    const g = c.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, '#020926');
    g.addColorStop(0.39, '#081741');
    g.addColorStop(0.5, '#3773ac');
    c.fillStyle = g;
    c.fillRect(0, 0, 8, 256);
  });
  scene.add(
    new T.Mesh(
      new T.SphereGeometry(145, 32, 32),
      new T.MeshBasicMaterial({ side: T.BackSide, map: sky }),
    ),
  );
  const lights = paint(512, 256, (c) => {
    const g = c.createRadialGradient(256, 128, 5, 256, 128, 125);
    g.addColorStop(0, 'white');
    g.addColorStop(0.32, '#b2e6ffee');
    g.addColorStop(1, '#3e9aff00');
    c.save();
    c.scale(2, 1);
    c.translate(-128, 0);
    c.fillStyle = g;
    c.fillRect(0, 0, 512, 256);
    c.restore();
    c.fillStyle = '#fff';
    for (let j = 0; j < 4; j++)
      for (let i = 0; i < 16; i++) c.fillRect(139 + i * 15, 99 + j * 15, 12, 12);
  });
  const lamp = new T.SpriteMaterial({
    map: lights,
    transparent: true,
    blending: T.AdditiveBlending,
    depthWrite: false,
  });
  for (let i = 0; i < 14; i++) {
    const a = ((i + 0.5) * Math.PI) / 7;
    const s = new T.Sprite(lamp);
    s.position.set(75 * Math.sin(a), 17.4, 75 * Math.cos(a));
    s.scale.set(26, 13, 1);
    scene.add(s);
  }
  scene.add(new T.HemisphereLight(0xfffcf0, 0xc0dbff, 1.85));
  const key = new T.DirectionalLight(0xffffff, 2.15);
  key.position.set(9, 14, -6);
  scene.add(key);
  const rim = new T.DirectionalLight(0xcedfff, 0.85);
  rim.position.set(-6, 4, 2);
  scene.add(rim);
}
