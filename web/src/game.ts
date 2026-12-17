// A small Breakout in plain canvas. Levels are short on purpose: each one ends at the Skippa gate.
const W = 360, H = 400, COLS = 6, BW = 52, BH = 16, GAP = 6, LEFT = (W - COLS * BW - (COLS - 1) * GAP) / 2;
const PADDLE_Y = 368, RADIUS = 6, STEP = 1 / 240;
const COLORS = ['#f2a65a', '#e4572e', '#76b041', '#17bebb', '#ffc914'];
const LEVELS = [
  ['..XX..', '..XX..'],
  ['.X..X.', '..XX..'],
  ['XX..XX', '..XX..'],
  ['.XXXX.', '.X..X.'],
  ['X.XX.X', '.X..X.', '..XX..'],
];
type Brick = { x: number; y: number; color: string };

export function createGame(canvas: HTMLCanvasElement, onClear: (level: number) => void) {
  canvas.width = W; canvas.height = H;
  const g = canvas.getContext('2d')!;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let state: 'idle' | 'serve' | 'run' = 'idle';
  let level = 1, bricks: Brick[] = [], misses = 0, serveAt = 0;
  let paddle = W / 2, paddleW = 84, target = W / 2, keys = 0;
  let ball = { x: 0, y: 0, vx: 0, vy: 0 };
  let sparks: { x: number; y: number; vx: number; vy: number; life: number; color: string }[] = [];
  let last = 0, carry = 0, paused = false, auto = false, wobble = 0;

  const speed = () => Math.min(400, 290 + level * 8);

  function load(n: number) {
    level = n;
    const rows = LEVELS[(n - 1) % LEVELS.length];
    bricks = rows.flatMap((row, r) => [...row].flatMap((c, i) =>
      c === 'X' ? [{ x: LEFT + i * (BW + GAP), y: 56 + r * (BH + GAP), color: COLORS[(r + n - 1) % COLORS.length] }] : []));
    paddleW = Math.max(60, 86 - n * 2);
    misses = 0; sparks = [];
    serve();
  }
  function serve() { state = 'serve'; serveAt = performance.now() + (auto ? 300 : 900); }
  function launch() {
    if (state !== 'serve') return;
    const a = (Math.random() - 0.5) * 0.9;
    ball.vx = Math.sin(a) * speed(); ball.vy = -Math.cos(a) * speed();
    state = 'run';
  }

  // "Play for me": stay under the ball and send it towards a brick.
  function steer() {
    const b = bricks[0];
    target = ball.x - (b ? Math.max(-30, Math.min(30, (b.x + BW / 2 - ball.x) * 0.22)) : 0) + wobble;
  }

  function step(dt: number) {
    if (auto) steer();
    if (keys) target = Math.max(0, Math.min(W, paddle + keys * 420 * dt * 2));
    paddle += Math.max(-900 * dt, Math.min(900 * dt, target - paddle));
    paddle = Math.max(paddleW / 2, Math.min(W - paddleW / 2, paddle));
    if (state === 'serve') { ball.x = paddle; ball.y = PADDLE_Y - RADIUS - 1; return; }
    if (state !== 'run') return;

    ball.x += ball.vx * dt; ball.y += ball.vy * dt;
    if (ball.x < RADIUS) { ball.x = RADIUS; ball.vx = Math.abs(ball.vx); }
    if (ball.x > W - RADIUS) { ball.x = W - RADIUS; ball.vx = -Math.abs(ball.vx); }
    if (ball.y < RADIUS) { ball.y = RADIUS; ball.vy = Math.abs(ball.vy); }
    if (ball.vy > 0 && ball.y > PADDLE_Y - RADIUS && ball.y < PADDLE_Y + 10 && Math.abs(ball.x - paddle) < paddleW / 2 + RADIUS) {
      const a = ((ball.x - paddle) / (paddleW / 2 + RADIUS)) * 1.05; // where it lands decides where it goes
      ball.vx = Math.sin(a) * speed(); ball.vy = -Math.cos(a) * speed();
      ball.y = PADDLE_Y - RADIUS - 1;
      wobble = (Math.random() - 0.5) * 30; // never the same shot twice, or it can loop forever
    }
    if (ball.y > H + 20) { misses++; serve(); return; }

    const i = bricks.findIndex((b) => ball.x > b.x - RADIUS && ball.x < b.x + BW + RADIUS && ball.y > b.y - RADIUS && ball.y < b.y + BH + RADIUS);
    if (i < 0) return;
    const b = bricks[i];
    const dx = Math.min(Math.abs(ball.x - b.x), Math.abs(ball.x - b.x - BW));
    const dy = Math.min(Math.abs(ball.y - b.y), Math.abs(ball.y - b.y - BH));
    if (ball.x > b.x && ball.x < b.x + BW || dy <= dx) ball.vy = Math.sign(ball.y - (b.y + BH / 2)) * Math.abs(ball.vy);
    else ball.vx = Math.sign(ball.x - (b.x + BW / 2)) * Math.abs(ball.vx);
    bricks.splice(i, 1);
    if (!still) for (let k = 0; k < 8; k++) sparks.push({ x: b.x + BW / 2, y: b.y + BH / 2, vx: (Math.random() - 0.5) * 220, vy: (Math.random() - 0.7) * 200, life: 0.5, color: b.color });
    if (!bricks.length) { state = 'idle'; onClear(level); }
  }

  function draw() {
    g.fillStyle = '#20242a'; g.fillRect(0, 0, W, H);
    g.fillStyle = '#2a2f37';
    for (let y = 20; y < H; y += 40) for (let x = 20; x < W; x += 40) g.fillRect(x, y, 2, 2);
    for (const b of bricks) {
      g.fillStyle = b.color; g.fillRect(b.x, b.y, BW, BH);
      g.fillStyle = '#ffffff44'; g.fillRect(b.x, b.y, BW, 3);
      g.fillStyle = '#00000044'; g.fillRect(b.x, b.y + BH - 3, BW, 3);
    }
    for (const s of sparks) { g.globalAlpha = Math.max(0, s.life * 2); g.fillStyle = s.color; g.fillRect(s.x, s.y, 4, 4); }
    g.globalAlpha = 1;
    g.fillStyle = '#e9ecef'; g.fillRect(Math.round(paddle - paddleW / 2), PADDLE_Y, paddleW, 8);
    g.fillStyle = '#17bebb'; g.fillRect(Math.round(paddle - paddleW / 2), PADDLE_Y + 8, paddleW, 3);
    if (state !== 'idle') { g.fillStyle = '#ffffff'; g.fillRect(Math.round(ball.x - RADIUS), Math.round(ball.y - RADIUS), RADIUS * 2, RADIUS * 2); }
    g.fillStyle = '#aab2bd'; g.font = '10px "Press Start 2P", monospace'; g.textAlign = 'left';
    g.fillText(`LEVEL ${level}`, 14, 28);
    if (state === 'serve') { g.textAlign = 'center'; g.fillText(misses ? 'NICE TRY, GO AGAIN' : 'GET READY', W / 2, 250); }
  }

  function frame(t: number) {
    const dt = Math.min(0.05, (t - last) / 1000); last = t;
    if (paused) { draw(); requestAnimationFrame(frame); return; }
    if (state === 'serve' && t > serveAt) launch();
    for (carry += dt * (auto ? 2.5 : 1); carry >= STEP; carry -= STEP) step(STEP);
    for (const s of sparks) { s.x += s.vx * dt; s.y += s.vy * dt; s.vy += 500 * dt; s.life -= dt; }
    sparks = sparks.filter((s) => s.life > 0);
    draw();
    requestAnimationFrame(frame);
  }
  requestAnimationFrame((t) => { last = t; frame(t); });

  const aim = (e: PointerEvent) => {
    const r = canvas.getBoundingClientRect();
    target = ((e.clientX - r.left) / r.width) * W;
  };
  // Follow the pointer anywhere on the page, so a thumb can rest below the board.
  addEventListener('pointermove', aim);
  canvas.addEventListener('pointerdown', (e) => { aim(e); launch(); });
  const held = new Set<string>();
  const key = (down: boolean) => (e: KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    if (down) held.add(e.key); else held.delete(e.key);
    keys = (held.has('ArrowRight') ? 1 : 0) - (held.has('ArrowLeft') ? 1 : 0);
    if (state !== 'idle') e.preventDefault();
  };
  addEventListener('keydown', key(true));
  addEventListener('keyup', key(false));
  addEventListener('blur', () => { held.clear(); keys = 0; });

  return {
    load,
    pause: (on: boolean) => { paused = on; },
    autopilot: (on: boolean) => { auto = on; },
    /** Clears the level at once, for players who want to see the payment, not play. */
    finish: () => { if (state === 'idle' || !bricks.length) return; bricks = []; state = 'idle'; onClear(level); },
    peek: () => ({ state, level, left: bricks.length, ballX: ball.x, ballY: ball.y, bricks }),
  };
}
