/* Visual effects: tile movement (FLIP), ghosts for eliminated tiles, particles, overlays.
   Everything is skipped or shortened when the OS asks for reduced motion. */
const FX = (() => {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const canvas = document.getElementById('fxCanvas');
  const ctx = canvas.getContext('2d');
  const overlay = document.getElementById('overlay');
  // In browser fullscreen only the fullscreen element (the game section) is drawn, so loose effects go in there.
  const layer = () => document.fullscreenElement || document.body;
  let particles = [];
  let running = false;
  let dpr = 1;

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = innerWidth * dpr;
    canvas.height = innerHeight * dpr;
  }
  resize();
  addEventListener('resize', resize);

  function loop() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    particles = particles.filter((p) => p.life > 0);
    for (const p of particles) {
      p.life -= 1;
      p.vx *= p.drag;
      p.vy = p.vy * p.drag + p.gravity;
      p.x += p.vx;
      p.y += p.vy;
      p.rot += p.spin;
      const t = p.life / p.maxLife;
      ctx.globalAlpha = Math.min(1, t * 1.6);
      ctx.fillStyle = p.color;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      if (p.shape === 'spark') {
        ctx.fillRect(-p.size * 2, -p.size / 4, p.size * 4 * t + 1, p.size / 2);
      } else if (p.shape === 'rect') {
        ctx.fillRect(-p.size, -p.size / 2, p.size * 2, p.size);
      } else {
        ctx.beginPath();
        ctx.arc(0, 0, p.size * (p.shape === 'smoke' ? 2 - t : 1), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
    ctx.globalAlpha = 1;
    if (particles.length) requestAnimationFrame(loop);
    else running = false;
  }

  function add(list) {
    if (reduced) return;
    particles.push(...list);
    if (!running) {
      running = true;
      requestAnimationFrame(loop);
    }
  }

  // A skin may recolour the effects with CSS custom properties on <body> (`--fx-spark: #111 #d2561f`, space
  // separated). Without them (the Command skin) the built-in colours below are used.
  function cssVar(name) {
    return getComputedStyle(document.body).getPropertyValue(`--fx-${name}`).trim();
  }
  function colors(name, fallback) {
    const v = cssVar(name);
    return v ? v.split(/\s+/) : fallback;
  }

  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

  function burst(x, y, { colors: list = colors('spark', ['#ffe39a', '#ffffff', '#f0c76a']), count = 28, speed = 7, life = 34, size = 3, shape = 'spark', gravity = 0.12, drag = 0.9 } = {}) {
    const out = [];
    for (let i = 0; i < count; i++) {
      const a = rand(0, Math.PI * 2);
      const s = rand(speed * 0.35, speed);
      const l = Math.round(rand(life * 0.6, life));
      out.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: l, maxLife: l, size: rand(size * 0.6, size), color: pick(list), shape, gravity, drag, rot: a, spin: shape === 'spark' ? 0 : rand(-0.2, 0.2) });
    }
    add(out);
  }

  function dust(x, y, colors) {
    burst(x, y, { colors, count: 22, speed: 3.2, life: 46, size: 2.6, shape: 'dot', gravity: 0.08, drag: 0.94 });
    burst(x, y, { colors: ['rgba(180,190,205,0.35)', 'rgba(120,130,145,0.3)'], count: 10, speed: 1.4, life: 60, size: 6, shape: 'smoke', gravity: -0.03, drag: 0.96 });
  }

  function confetti(colors) {
    const list = [];
    for (let i = 0; i < 170; i++) {
      const l = Math.round(rand(140, 220));
      list.push({ x: rand(0, innerWidth), y: rand(-innerHeight * 0.5, -10), vx: rand(-1.5, 1.5), vy: rand(1, 4), life: l, maxLife: l, size: rand(3, 6), color: pick(colors), shape: 'rect', gravity: 0.05, drag: 0.99, rot: rand(0, 6), spin: rand(-0.25, 0.25) });
    }
    add(list);
  }

  const center = (rect) => [rect.left + rect.width / 2, rect.top + rect.height / 2];

  // ---------- board animation ----------

  /** Records where every tile is before the board is re-rendered. */
  function snapshot(board) {
    const map = new Map();
    board.querySelectorAll('.unit[data-id]').forEach((el) => {
      map.set(el.dataset.id, { rect: el.getBoundingClientRect(), node: el.cloneNode(true), hidden: el.classList.contains('enemy') });
    });
    return map;
  }

  function cellRect(board, pos) {
    const cell = pos && board.querySelector(`.cell[data-r="${pos[0]}"][data-c="${pos[1]}"]`);
    return cell ? cell.getBoundingClientRect() : null;
  }

  function slide(el, from, to, duration = 240, delay = 0) {
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    if (!dx && !dy) return;
    el.style.zIndex = 5;
    const anim = el.animate(
      [{ transform: `translate(${dx}px, ${dy}px) scale(1.08)` }, { transform: 'translate(0,0) scale(1)' }],
      { duration: reduced ? 1 : duration, delay, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' }
    );
    anim.onfinish = () => { el.style.zIndex = ''; };
  }

  function ghost(entry) {
    const g = entry.node;
    g.classList.add('fx-ghost');
    Object.assign(g.style, { left: `${entry.rect.left}px`, top: `${entry.rect.top}px`, width: `${entry.rect.width}px`, height: `${entry.rect.height}px` });
    layer().append(g);
    return g;
  }

  function shatter(g, colors, delay) {
    setTimeout(() => {
      const r = g.getBoundingClientRect();
      dust(...center(r), colors);
      g.animate(
        [{ opacity: 1, transform: 'scale(1) rotate(0)' }, { opacity: 0, transform: `scale(0.4) rotate(${rand(-25, 25)}deg)`, filter: cssVar('shatter-filter') || 'blur(2px)' }],
        { duration: 380, easing: 'ease-in', fill: 'forwards' }
      ).onfinish = () => g.remove();
    }, reduced ? 0 : delay);
  }

  // Read when used, so a skin change takes effect at once.
  const TEAM_COLORS = {
    get blue() { return colors('team-blue', ['#8cc0ff', '#3d8bfd', '#cfe3ff']); },
    get red() { return colors('team-red', ['#ffa3a0', '#f0524f', '#ffd6d4']); }
  };

  /**
   * Animates the freshly rendered board compared with the snapshot taken before it.
   * info: { phase, setup, move: {from,to,color,challenge} | null, you } (you is null for spectators)
   */
  function animateBoard(board, before, info) {
    if (!before) return;
    const now = new Map();
    board.querySelectorAll('.unit[data-id]').forEach((el) => now.set(el.dataset.id, el));
    let dropIndex = 0;

    for (const [id, el] of now) {
      const prev = before.get(id);
      const to = el.getBoundingClientRect();
      if (prev) {
        slide(el, prev.rect, to);
        // enemy tile revealed at the end of the game
        if (prev.hidden && !el.classList.contains('enemy') && !reduced) {
          el.animate([{ transform: 'rotateY(90deg)' }, { transform: 'rotateY(0)' }], { duration: 420, delay: 120 + Math.random() * 500, easing: 'ease-out', fill: 'backwards' });
        }
      } else if (!reduced) {
        // new tile: placed in setup, or enemy army appearing when battle begins
        el.animate(
          [{ opacity: 0, transform: 'translateY(-14px) scale(1.25)' }, { opacity: 1, transform: 'translateY(2px) scale(0.97)', offset: 0.7 }, { opacity: 1, transform: 'none' }],
          { duration: 320, delay: info.setupBurst ? dropIndex++ * 22 : 0, easing: 'ease-out', fill: 'backwards' }
        );
      }
    }

    // Tiles that vanished: eliminated in a challenge (or taken back to the tray during setup).
    const gone = [...before.entries()].filter(([id]) => !now.has(id));
    const move = info.move;
    if (move && move.challenge) {
      const target = cellRect(board, move.to);
      const [tx, ty] = target ? center(target) : [0, 0];
      const impactAt = 230;
      for (const [, entry] of gone) {
        const g = ghost(entry);
        const color = entry.node.classList.contains('blue') ? 'blue' : 'red';
        const isAttacker = color === move.color;
        if (isAttacker && target) {
          // the losing attacker still charges into the square before it falls
          g.animate(
            [{ transform: 'translate(0,0)' }, { transform: `translate(${target.left - entry.rect.left}px, ${target.top - entry.rect.top}px)` }],
            { duration: reduced ? 1 : impactAt, easing: 'cubic-bezier(.5,0,.8,.6)', fill: 'forwards' }
          );
        }
        shatter(g, TEAM_COLORS[color], impactAt + 60);
      }
      setTimeout(() => {
        burst(tx, ty, { count: 34, speed: 9 });
        burst(tx, ty, { colors: colors('impact', ['#ffffff']), count: 8, speed: 3, life: 14, size: 7, shape: 'dot' });
        const cell = board.querySelector(`.cell[data-r="${move.to[0]}"][data-c="${move.to[1]}"]`);
        if (cell && !reduced) cell.animate([{ backgroundColor: cssVar('flash') || 'rgba(255,240,200,0.9)' }, { backgroundColor: cssVar('flash-end') || 'rgba(255,240,200,0)' }], { duration: 420, easing: 'ease-out' });
        shake(board.closest('.board-wrapper'));
        if (!info.you) {
          // spectators: the outcome from no one's side
          floatText(tx, ty - 10, { attacker: 'Attacker won', defender: 'Defender held', both: 'Both fell' }[move.challenge], 'tie');
          return;
        }
        const mine = move.color === info.you;
        const result = move.challenge === 'both' ? 'tie' : (move.challenge === 'attacker') === mine ? 'won' : 'lost';
        floatText(tx, ty - 10, { won: 'Won', lost: 'Lost', tie: 'Both fell' }[result], result);
      }, reduced ? 0 : impactAt);
    } else {
      for (const [, entry] of gone) {
        const g = ghost(entry);
        g.animate([{ opacity: 1 }, { opacity: 0, transform: 'scale(0.8)' }], { duration: 200, fill: 'forwards' }).onfinish = () => g.remove();
      }
    }
  }

  function shake(el) {
    if (!el || reduced) return;
    el.classList.remove('shake');
    void el.offsetWidth;
    el.classList.add('shake');
  }

  function floatText(x, y, text, cls) {
    const t = document.createElement('div');
    t.className = `float-text ${cls}`;
    t.textContent = text;
    t.style.left = `${x}px`;
    t.style.top = `${y}px`;
    layer().append(t);
    setTimeout(() => t.remove(), 1600);
  }

  /** Big stencil title. stay=true keeps it until clicked (used for game over). */
  function title(big, sub = '', kind = '', stay = false) {
    overlay.innerHTML = '';
    const card = document.createElement('div');
    card.className = `title-card ${kind}${stay ? ' stay' : ''}`;
    const b = document.createElement('span');
    b.className = 'big';
    b.textContent = big;
    card.append(b);
    if (sub) {
      const s = document.createElement('span');
      s.className = 'sub';
      s.textContent = sub;
      card.append(s);
    }
    if (stay) {
      const h = document.createElement('span');
      h.className = 'hint-close';
      h.textContent = 'Click to view the board';
      card.append(h);
      card.addEventListener('click', () => clearTitle());
      setTimeout(() => card.isConnected && clearTitle(), 6000);
    } else {
      setTimeout(() => card.remove(), 2700);
    }
    overlay.append(card);
  }

  function clearTitle() {
    const card = overlay.querySelector('.title-card');
    if (!card) return;
    card.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 300, fill: 'forwards' }).onfinish = () => card.remove();
  }

  return { snapshot, animateBoard, burst, confetti, shake, floatText, title, clearTitle, TEAM_COLORS, colors, reduced };
})();
