/* =====================================================================
   MINIJOGO: LABIRINTO DO "FICAR NA MIÚDA" (itens 4, 17, 18, 23)
   Fuja até o esconderijo sem entrar no cone de visão dos guardas.
   Cada pista do delegado coloca mais um guarda; com 2+ pistas o próprio
   Delegado Amaral entra no labirinto (mais rápido).
   ===================================================================== */
(function (root) {
  "use strict";
  var EDM = (root.EDM = root.EDM || {});
  var D = EDM.Dom;
  var DIRS = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
  ];
  var KEY_DIR = { ArrowUp: "up", w: "up", W: "up", ArrowDown: "down", s: "down", S: "down", ArrowLeft: "left", a: "left", A: "left", ArrowRight: "right", d: "right", D: "right" };
  var CELL = 24; // unidade da jogabilidade (velocidade, colisão e cone em "células" de 24)
  var SCALE = 3; // o desenho sai 3x maior: 72 px por célula, pra pixel art ficar nítida
  var T = CELL * SCALE;

  var canvas, ctx, cfg, grid, cols, rows, player, guards, game, held, drag;

  /* ---------- arte (img/labirinto/) ----------
     Personagens: faixa de 9 quadros 72x88, virados pra direita:
     0 frente parado · 1 frente passo A · 2 frente passo B · 3 costas parado · 4 costas A ·
     5 costas B · 6 lado parado · 7 lado A · 8 lado B. A esquerda é o lado espelhado.  */
  var FW = 72;
  var FH = 88;
  var ART_FILES = {
    jornalista: "img/labirinto/jornalista.webp",
    guarda: "img/labirinto/guarda.webp",
    delegado: "img/labirinto/delegado.webp",
    chao: "img/labirinto/chao.webp",
    concreto: "img/labirinto/parede-concreto.webp",
    borda: "img/labirinto/parede-borda.webp",
    face: "img/labirinto/parede-face.webp",
  };
  var FLOOR_ASPHALT = 14; // chao.webp: 14 pisos de asfalto e depois 6 de pedra
  var FLOOR_STONE = 6;
  var FACE_H = 31; // parede-face.webp: 5 faces de tijolo de 31 px empilhadas
  var FACE_WEIGHTS = [0.55, 0.22, 0.09, 0.07, 0.07]; // lisa, lisa 2, cano, quebrada, musgo
  var WALK = [1, 0, 2, 0]; // ciclo de passo: A, parado, B, parado
  var art = null; // arte pronta pra partida atual (null = desenho reserva)
  var artPromise = null;
  var bg = null; // labirinto fixo (chão + paredes + saída), desenhado 1 vez por partida
  var exitGlow = null;

  function makeCanvas(w, h) {
    var c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    var cx = c.getContext("2d");
    cx.imageSmoothingEnabled = false;
    return { canvas: c, ctx: cx };
  }
  /* carrega tudo uma vez; se algo falhar ou demorar, a partida usa o desenho reserva */
  function loadArt() {
    if (artPromise) return artPromise;
    var keys = Object.keys(ART_FILES);
    var loads = keys.map(function (key) {
      return new Promise(function (ok, fail) {
        var img = new Image();
        img.onload = function () {
          ok(img);
        };
        img.onerror = fail;
        img.src = ART_FILES[key];
      });
    });
    var timeout = new Promise(function (ok) {
      setTimeout(function () {
        ok(null);
      }, 6000);
    });
    artPromise = Promise.race([Promise.all(loads), timeout])
      .then(function (imgs) {
        if (!imgs) return null;
        var a = {};
        keys.forEach(function (key, i) {
          a[key] = imgs[i];
        });
        ["jornalista", "guarda", "delegado"].forEach(function (key) {
          a[key + "Left"] = mirrorStrip(a[key]);
        });
        a.bordaL = rotated(a.borda, -1);
        a.bordaR = rotated(a.borda, 1);
        return a;
      })
      .catch(function () {
        return null;
      })
      .then(function (a) {
        if (!a) artPromise = null; // tenta de novo na próxima partida
        return a;
      });
    return artPromise;
  }
  /* espelha cada quadro no próprio lugar (a ordem dos quadros na faixa continua a mesma) */
  function mirrorStrip(img) {
    var m = makeCanvas(img.width, img.height);
    for (var i = 0; i < Math.floor(img.width / FW); i++) {
      m.ctx.save();
      m.ctx.translate((i + 1) * FW, 0);
      m.ctx.scale(-1, 1);
      m.ctx.drawImage(img, i * FW, 0, FW, FH, 0, 0, FW, FH);
      m.ctx.restore();
    }
    return m.canvas;
  }
  /* faixa da borda (72x8) em pé: dir -1 = parte clara virada pra esquerda, 1 = pra direita */
  function rotated(img, dir) {
    var r = makeCanvas(img.height, img.width);
    r.ctx.translate(img.height / 2, img.width / 2);
    r.ctx.rotate((dir * Math.PI) / 2);
    r.ctx.drawImage(img, -img.width / 2, -img.height / 2);
    return r.canvas;
  }
  function pickWeighted(weights) {
    var x = Math.random();
    for (var i = 0; i < weights.length; i++) {
      x -= weights[i];
      if (x <= 0) return i;
    }
    return 0;
  }

  function isWall(px, py) {
    var c = Math.floor(px / CELL);
    var r = Math.floor(py / CELL);
    return r < 0 || c < 0 || r >= rows || c >= cols || grid[r][c] === 1;
  }
  function isFree(x, y, rad) {
    return !(isWall(x - rad, y - rad) || isWall(x + rad, y - rad) || isWall(x - rad, y + rad) || isWall(x + rad, y + rad));
  }
  function angDiff(a, b) {
    var d = a - b;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    return d;
  }

  /* ---------- geração (backtracking + atalhos para criar ciclos) ---------- */
  function generate() {
    cols = cfg.cols;
    rows = cfg.rows;
    grid = [];
    for (var r = 0; r < rows; r++) grid.push(new Array(cols).fill(1));
    var stack = [[1, 1]];
    grid[1][1] = 0;
    while (stack.length) {
      var top = stack[stack.length - 1];
      var options = [
        [2, 0],
        [-2, 0],
        [0, 2],
        [0, -2],
      ].filter(function (d) {
        var nx = top[0] + d[0];
        var ny = top[1] + d[1];
        return nx > 0 && ny > 0 && nx < cols - 1 && ny < rows - 1 && grid[ny][nx] === 1;
      });
      if (!options.length) {
        stack.pop();
        continue;
      }
      var d = options[Math.floor(Math.random() * options.length)];
      grid[top[1] + d[1] / 2][top[0] + d[0] / 2] = 0;
      grid[top[1] + d[1]][top[0] + d[0]] = 0;
      stack.push([top[0] + d[0], top[1] + d[1]]);
    }
    for (var y = 1; y < rows - 1; y++)
      for (var x = 1; x < cols - 1; x++)
        if (grid[y][x] && Math.random() < cfg.shortcutChance) {
          var horizontal = x % 2 === 0 && y % 2 === 1 && !grid[y][x - 1] && !grid[y][x + 1];
          var vertical = y % 2 === 0 && x % 2 === 1 && !grid[y - 1][x] && !grid[y + 1][x];
          if (horizontal || vertical) grid[y][x] = 0;
        }
  }

  function spawnGuards(setup) {
    var cells = [];
    for (var y = 1; y < rows; y += 2) for (var x = 1; x < cols; x += 2) if (x + y > 12 && !(x === cols - 2 && y === rows - 2)) cells.push([x, y]);
    guards = [];
    for (var i = 0; i < setup.guards && cells.length; i++) {
      var cell = cells.splice(Math.floor(Math.random() * cells.length), 1)[0];
      guards.push(makeGuard(cell, false));
    }
    if (setup.delegado && cells.length) guards.push(makeGuard(cells.splice(Math.floor(Math.random() * cells.length), 1)[0], true));
  }
  function makeGuard(cell, isDelegado) {
    return { x: (cell[0] + 0.5) * CELL, y: (cell[1] + 0.5) * CELL, cx: cell[0], cy: cell[1], tx: cell[0], ty: cell[1], dx: 1, dy: 0, va: 0, mode: "patrol", lost: 0, last: null, delegado: isDelegado };
  }

  /* ---------- IA dos guardas (patrulha + perseguição com BFS) ---------- */
  function bfsNext(from, to) {
    var key = function (x, y) {
      return y * cols + x;
    };
    var prev = new Map([[key(from[0], from[1]), null]]);
    var queue = [from];
    while (queue.length) {
      var cur = queue.shift();
      if (cur[0] === to[0] && cur[1] === to[1]) break;
      DIRS.forEach(function (d) {
        var nx = cur[0] + d[0];
        var ny = cur[1] + d[1];
        if (!grid[ny][nx] && !prev.has(key(nx, ny))) {
          prev.set(key(nx, ny), cur);
          queue.push([nx, ny]);
        }
      });
    }
    var node = to;
    if (!prev.has(key(node[0], node[1]))) return null;
    for (;;) {
      var p = prev.get(key(node[0], node[1]));
      if (!p) return null;
      if (p[0] === from[0] && p[1] === from[1]) return node;
      node = p;
    }
  }
  function lineOfSight(x1, y1, x2, y2) {
    var dist = Math.hypot(x2 - x1, y2 - y1);
    var n = Math.ceil(dist / 4);
    for (var i = 1; i < n; i++) if (isWall(x1 + ((x2 - x1) * i) / n, y1 + ((y2 - y1) * i) / n)) return false;
    return true;
  }
  function sees(g) {
    var dx = player.x - g.x;
    var dy = player.y - g.y;
    var dist = Math.hypot(dx, dy);
    if (dist > cfg.visionRange * CELL) return false;
    if (dist > CELL * 1.3 && Math.abs(angDiff(Math.atan2(dy, dx), g.va)) > cfg.visionFov / 2) return false;
    return lineOfSight(g.x, g.y, player.x, player.y);
  }
  function patrol(g) {
    var open = DIRS.filter(function (d) {
      return !grid[g.cy + d[1]][g.cx + d[0]];
    });
    var forward = open.filter(function (d) {
      return !(d[0] === -g.dx && d[1] === -g.dy);
    });
    if (!forward.length) forward = open;
    var straight = forward.filter(function (d) {
      return d[0] === g.dx && d[1] === g.dy;
    })[0];
    var d = straight && Math.random() < 0.7 ? straight : forward[Math.floor(Math.random() * forward.length)];
    g.dx = d[0];
    g.dy = d[1];
    g.tx = g.cx + d[0];
    g.ty = g.cy + d[1];
  }
  function pickNext(g) {
    if (g.mode === "chase" && g.last && !(g.cx === g.last[0] && g.cy === g.last[1])) {
      var next = bfsNext([g.cx, g.cy], g.last);
      if (next) {
        g.dx = next[0] - g.cx;
        g.dy = next[1] - g.cy;
        g.tx = next[0];
        g.ty = next[1];
        return;
      }
    }
    patrol(g);
  }

  /* ---------- atualização ---------- */
  function inputVector() {
    var vx = (held.right ? 1 : 0) - (held.left ? 1 : 0);
    var vy = (held.down ? 1 : 0) - (held.up ? 1 : 0);
    if (drag && drag.active && Math.hypot(drag.vx, drag.vy) > 0.25) {
      vx = drag.vx;
      vy = drag.vy;
    }
    var len = Math.hypot(vx, vy);
    return len ? [vx / len, vy / len] : [0, 0];
  }

  function update(dt) {
    game.time -= dt;
    D.$("maze-time").textContent = Math.max(0, Math.ceil(game.time));
    if (game.time <= 0) return end(false, "A viatura chegou antes de você se esconder.");
    var v = inputVector();
    var step = cfg.playerSpeed * game.speedMult * CELL * dt;
    if (v[0] && isFree(player.x + v[0] * step, player.y, player.r)) player.x += v[0] * step;
    if (v[1] && isFree(player.x, player.y + v[1] * step, player.r)) player.y += v[1] * step;
    var pc = [Math.floor(player.x / CELL), Math.floor(player.y / CELL)];
    for (var i = 0; i < guards.length; i++) {
      var g = guards[i];
      if (g.tx === g.cx && g.ty === g.cy) pickNext(g);
      if (sees(g)) {
        if (g.mode !== "chase") EDM.Audio.play("alert");
        g.mode = "chase";
        g.lost = 0;
        g.last = pc.slice();
      } else if (g.mode === "chase") {
        g.lost += dt;
        if (g.lost > cfg.loseSight) {
          g.mode = "patrol";
          g.last = null;
        }
      }
      var speed = (g.delegado ? cfg.delegadoSpeed : g.mode === "chase" ? cfg.chaseSpeed : cfg.guardSpeed) * CELL * dt;
      var tx = (g.tx + 0.5) * CELL;
      var ty = (g.ty + 0.5) * CELL;
      var dist = Math.hypot(tx - g.x, ty - g.y);
      if (dist <= speed) {
        g.x = tx;
        g.y = ty;
        g.cx = g.tx;
        g.cy = g.ty;
        pickNext(g);
      } else {
        g.x += ((tx - g.x) / dist) * speed;
        g.y += ((ty - g.y) / dist) * speed;
      }
      g.va += angDiff(Math.atan2(g.dy, g.dx), g.va) * Math.min(1, dt * 8);
      if (Math.hypot(player.x - g.x, player.y - g.y) < player.r + CELL * 0.3) return end(false, g.delegado ? "O próprio Delegado Amaral te pegou pelo capuz." : "Um guarda te reconheceu pela foto do perfil.");
    }
    if (pc[0] === cols - 2 && pc[1] === rows - 2) end(true, "Você chegou ao esconderijo. Ninguém te viu.");
  }

  /* ---------- desenho com a arte (pixel art em 72 px por célula) ---------- */
  function isFloorCell(x, y) {
    return y >= 0 && x >= 0 && y < rows && x < cols && !grid[y][x];
  }
  /* labirinto fixo: chão, paredes, sombras e saída num canvas separado (1 vez por partida) */
  function buildBackground() {
    var b = makeCanvas(cols * T, rows * T);
    var c = b.ctx;
    // calçadas de pedra em 2 ou 3 trechos; o resto é asfalto com pisos sorteados e girados
    var plazas = [];
    for (var p = 0; p < 2 + Math.floor(Math.random() * 2); p++) {
      plazas.push({ x: 1 + Math.floor(Math.random() * (cols - 5)), y: 1 + Math.floor(Math.random() * (rows - 5)), w: 3 + Math.floor(Math.random() * 2), h: 2 + Math.floor(Math.random() * 2) });
    }
    var inPlaza = function (x, y) {
      return plazas.some(function (q) {
        return x >= q.x && x < q.x + q.w && y >= q.y && y < q.y + q.h;
      });
    };
    for (var y = 0; y < rows; y++)
      for (var x = 0; x < cols; x++) {
        if (grid[y][x]) continue;
        var stone = inPlaza(x, y);
        var idx = stone ? FLOOR_ASPHALT + Math.floor(Math.random() * FLOOR_STONE) : Math.floor(Math.random() * FLOOR_ASPHALT);
        c.save();
        c.translate(x * T + T / 2, y * T + T / 2);
        if (!stone) c.rotate((Math.floor(Math.random() * 4) * Math.PI) / 2);
        c.drawImage(art.chao, idx * T, 0, T, T, -T / 2, -T / 2, T, T);
        c.restore();
      }
    // noite: escurece o chão e põe sombra embaixo e dos lados das paredes
    c.fillStyle = "rgba(6, 9, 22, 0.42)";
    c.fillRect(0, 0, cols * T, rows * T);
    for (y = 0; y < rows; y++)
      for (x = 0; x < cols; x++) {
        if (grid[y][x]) continue;
        var px = x * T;
        var py = y * T;
        if (!isFloorCell(x, y - 1)) {
          var g = c.createLinearGradient(0, py, 0, py + 22);
          g.addColorStop(0, "rgba(0, 0, 0, 0.55)");
          g.addColorStop(1, "rgba(0, 0, 0, 0)");
          c.fillStyle = g;
          c.fillRect(px, py, T, 22);
        }
        c.fillStyle = "rgba(0, 0, 0, 0.28)";
        if (!isFloorCell(x - 1, y)) c.fillRect(px, py, 6, T);
        if (!isFloorCell(x + 1, y)) c.fillRect(px + T - 4, py, 4, T);
      }
    // paredes: topo de concreto, beirada clara virada pro corredor e face de tijolo embaixo
    var conc = makeCanvas(T * 2, T * 2);
    for (var k = 0; k < 4; k++) conc.ctx.drawImage(art.concreto, k * T, 0, T, T, (k % 2) * T, Math.floor(k / 2) * T, T, T);
    var concPattern = c.createPattern(conc.canvas, "repeat");
    for (y = 0; y < rows; y++)
      for (x = 0; x < cols; x++) {
        if (!grid[y][x]) continue;
        px = x * T;
        py = y * T;
        var faceBelow = isFloorCell(x, y + 1);
        var topH = faceBelow ? T - FACE_H : T;
        c.fillStyle = concPattern;
        c.fillRect(px, py, T, topH);
        if (isFloorCell(x, y - 1)) c.drawImage(art.borda, px, py, T, 8);
        if (isFloorCell(x - 1, y)) c.drawImage(art.bordaL, 0, 0, 8, Math.min(T, topH), px, py, 8, topH);
        if (isFloorCell(x + 1, y)) c.drawImage(art.bordaR, 0, 0, 8, Math.min(T, topH), px + T - 8, py, 8, topH);
        if (faceBelow) {
          c.drawImage(art.face, 0, pickWeighted(FACE_WEIGHTS) * FACE_H, T, FACE_H, px, py + topH, T, FACE_H);
          c.fillStyle = "rgba(0, 0, 0, 0.55)";
          if (isFloorCell(x - 1, y)) c.fillRect(px, py + topH, 2, FACE_H);
          if (isFloorCell(x + 1, y)) c.fillRect(px + T - 2, py + topH, 2, FACE_H);
        }
      }
    c.fillStyle = "rgba(4, 6, 16, 0.16)";
    c.fillRect(0, 0, cols * T, rows * T);
    // vinheta: bordas mais escuras, centro um pouco mais aberto
    var vig = c.createRadialGradient(cols * T * 0.5, rows * T * 0.5, rows * T * 0.35, cols * T * 0.5, rows * T * 0.5, cols * T * 0.62);
    vig.addColorStop(0, "rgba(0, 0, 0, 0)");
    vig.addColorStop(1, "rgba(0, 0, 0, 0.45)");
    c.fillStyle = vig;
    c.fillRect(0, 0, cols * T, rows * T);
    drawExit(c);
    bg = b.canvas;
    // brilho da saída, desenhado por cima a cada quadro com intensidade pulsando
    var glow = makeCanvas(T * 3, T * 3);
    var gg = glow.ctx.createRadialGradient(T * 1.5, T * 1.5, 0, T * 1.5, T * 1.5, T * 1.5);
    gg.addColorStop(0, "rgba(40, 255, 140, 0.55)");
    gg.addColorStop(1, "rgba(40, 255, 140, 0)");
    glow.ctx.fillStyle = gg;
    glow.ctx.fillRect(0, 0, T * 3, T * 3);
    exitGlow = glow.canvas;
  }
  /* esconderijo verde + placa "SAÍDA" em neon verde, tudo desenhado por código */
  function roundRect(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }
  function drawExit(c) {
    var x0 = (cols - 2) * T;
    var y0 = (rows - 2) * T;
    c.save();
    c.fillStyle = "#0b2a1b";
    c.strokeStyle = "#1fd67a";
    c.lineWidth = 3;
    c.shadowColor = "#1fd67a";
    c.shadowBlur = 18;
    roundRect(c, x0 + 10, y0 + 14, T - 20, T - 22, 8);
    c.fill();
    c.stroke();
    c.shadowBlur = 0;
    // porta de alçapão: tábuas e puxador
    c.strokeStyle = "rgba(31, 214, 122, 0.55)";
    c.lineWidth = 2;
    for (var i = 1; i < 4; i++) {
      c.beginPath();
      c.moveTo(x0 + 14, y0 + 14 + (i * (T - 22)) / 4);
      c.lineTo(x0 + T - 14, y0 + 14 + (i * (T - 22)) / 4);
      c.stroke();
    }
    c.fillStyle = "#7dffbe";
    c.fillRect(x0 + T / 2 - 5, y0 + T / 2 + 2, 10, 4);
    // placa neon
    var sw = 84;
    var sh = 30;
    var sx = x0 + (T - sw) / 2;
    var sy = y0 - 16;
    c.fillStyle = "#04140c";
    c.strokeStyle = "#39ff9a";
    c.lineWidth = 2.5;
    c.shadowColor = "#39ff9a";
    c.shadowBlur = 14;
    roundRect(c, sx, sy, sw, sh, 5);
    c.fill();
    c.stroke();
    c.font = "800 22px 'Barlow Condensed', 'Arial Narrow', sans-serif";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillStyle = "#c8ffe0";
    c.shadowBlur = 10;
    c.fillText("SAÍDA", sx + sw / 2, sy + sh / 2 + 1);
    c.shadowBlur = 0;
    c.restore();
  }

  function drawArt(now) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.drawImage(bg, 0, 0);
    ctx.globalCompositeOperation = "lighter";
    ctx.globalAlpha = 0.45 + 0.25 * Math.sin(now / 320);
    ctx.drawImage(exitGlow, (cols - 3.5) * T, (rows - 3.5) * T);
    ctx.globalAlpha = 1;
    // cones de luz (mesma geometria da regra de visão), em coordenadas do jogo
    ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    guards.forEach(drawLightCone);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    // personagens de cima pra baixo, pra quem está mais embaixo ficar na frente
    var actors = guards.map(function (g) {
      return { who: g, y: g.y };
    });
    actors.push({ who: player, y: player.y });
    actors.sort(function (a, b) {
      return a.y - b.y;
    });
    actors.forEach(function (a) {
      if (a.who === player) drawActor(player, art.jornalista, art.jornalistaLeft, player.r, null);
      else drawActor(a.who, a.who.delegado ? art.delegado : art.guarda, a.who.delegado ? art.delegadoLeft : art.guardaLeft, CELL * 0.3, a.who);
    });
  }
  function drawLightCone(g) {
    var range = cfg.visionRange * CELL;
    ctx.beginPath();
    ctx.moveTo(g.x, g.y);
    for (var i = 0; i <= 24; i++) {
      var a = g.va - cfg.visionFov / 2 + (cfg.visionFov * i) / 24;
      var r = 0;
      while (r < range && !isWall(g.x + Math.cos(a) * r, g.y + Math.sin(a) * r)) r += 3;
      ctx.lineTo(g.x + Math.cos(a) * r, g.y + Math.sin(a) * r);
    }
    ctx.closePath();
    var chase = g.mode === "chase";
    var light = ctx.createRadialGradient(g.x, g.y, CELL * 0.2, g.x, g.y, range);
    light.addColorStop(0, chase ? "rgba(255, 70, 55, 0.62)" : "rgba(255, 205, 95, 0.58)");
    light.addColorStop(0.55, chase ? "rgba(235, 40, 35, 0.3)" : "rgba(255, 176, 60, 0.28)");
    light.addColorStop(1, chase ? "rgba(200, 20, 20, 0)" : "rgba(255, 150, 40, 0)");
    ctx.globalCompositeOperation = "lighter";
    ctx.fillStyle = light;
    ctx.fill();
  }
  /* sprite virado pra direção do movimento; parado = quadro parado, andando = ciclo de passos */
  function drawActor(o, strip, stripLeft, footR, guard) {
    var mx = o.x - (o.lx === undefined ? o.x : o.lx);
    var my = o.y - (o.ly === undefined ? o.y : o.ly);
    var moved = Math.hypot(mx, my);
    o.lx = o.x;
    o.ly = o.y;
    if (guard) {
      // guarda olha pra onde anda (dx, dy), o mesmo lado do cone
      o.face = guard.dx > 0 ? "right" : guard.dx < 0 ? "left" : guard.dy < 0 ? "up" : "down";
    } else if (Math.max(Math.abs(mx), Math.abs(my)) > 0.25) {
      // só vira com movimento de verdade: um deslize mínimo na parede não muda o lado
      o.face = Math.abs(mx) >= Math.abs(my) ? (mx > 0 ? "right" : "left") : my > 0 ? "down" : "up";
    }
    var face = o.face || "down";
    o.anim = (o.anim || 0) + moved;
    var walking = moved > 0.05;
    var step = walking ? WALK[Math.floor(o.anim / 11) % 4] : 0;
    var base = face === "down" ? 0 : face === "up" ? 3 : 6;
    var src = face === "left" ? stripLeft : strip;
    var footX = Math.round(o.x * SCALE);
    var footY = Math.round((o.y + footR) * SCALE);
    // sombra no chão (o delegado ganha um aro dourado pra ser reconhecido de longe)
    ctx.fillStyle = "rgba(0, 0, 0, 0.45)";
    ctx.beginPath();
    ctx.ellipse(footX, footY - 2, 22, 8, 0, 0, 6.2832);
    ctx.fill();
    if (guard && guard.delegado) {
      ctx.strokeStyle = "rgba(242, 193, 78, 0.9)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.ellipse(footX, footY - 2, 26, 10, 0, 0, 6.2832);
      ctx.stroke();
    }
    var bob = step ? 2 : 0;
    ctx.drawImage(src, (base + step) * FW, 0, FW, FH, footX - FW / 2, footY - FH + 4 - bob, FW, FH);
    if (guard && guard.mode === "chase") {
      var bx = footX;
      var by = footY - FH - 8;
      ctx.fillStyle = "#ff3b3b";
      ctx.beginPath();
      ctx.arc(bx, by, 13, 0, 6.2832);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.font = "900 20px 'Barlow Condensed', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("!", bx, by + 1);
    }
  }

  function draw(now) {
    if (art && bg) return drawArt(now);
    ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
    drawFallback();
  }

  /* ---------- desenho reserva (formas simples, se a arte não carregar) ---------- */
  function drawFallback() {
    for (var y = 0; y < rows; y++)
      for (var x = 0; x < cols; x++) {
        if (grid[y][x]) {
          ctx.fillStyle = "#2b3358";
          ctx.fillRect(x * CELL, y * CELL, CELL, CELL);
          ctx.fillStyle = "#3a4472";
          ctx.fillRect(x * CELL, y * CELL, CELL, 3);
          ctx.fillStyle = "#1d2340";
          ctx.fillRect(x * CELL, y * CELL + CELL - 3, CELL, 3);
        } else {
          ctx.fillStyle = (x + y) % 2 ? "#171b2d" : "#1a1f33";
          ctx.fillRect(x * CELL, y * CELL, CELL, CELL);
        }
      }
    var ex = (cols - 2) * CELL;
    var ey = (rows - 2) * CELL;
    ctx.fillStyle = "#1fd67a";
    ctx.shadowColor = "#1fd67a";
    ctx.shadowBlur = 16;
    ctx.fillRect(ex + 4, ey + 4, CELL - 8, CELL - 8);
    ctx.shadowBlur = 0;
    guards.forEach(drawCone);
    guards.forEach(drawGuard);
    ctx.fillStyle = "#5aa0ff";
    ctx.shadowColor = "#5aa0ff";
    ctx.shadowBlur = 12;
    ctx.beginPath();
    ctx.arc(player.x, player.y, player.r, 0, 6.2832);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = "#1d3b8f";
    ctx.beginPath();
    ctx.arc(player.x, player.y - player.r * 0.25, player.r * 0.75, Math.PI, 0);
    ctx.fill();
  }
  function drawCone(g) {
    var range = cfg.visionRange * CELL;
    ctx.beginPath();
    ctx.moveTo(g.x, g.y);
    for (var i = 0; i <= 24; i++) {
      var a = g.va - cfg.visionFov / 2 + (cfg.visionFov * i) / 24;
      var r = 0;
      while (r < range && !isWall(g.x + Math.cos(a) * r, g.y + Math.sin(a) * r)) r += 3;
      ctx.lineTo(g.x + Math.cos(a) * r, g.y + Math.sin(a) * r);
    }
    ctx.closePath();
    ctx.fillStyle = g.mode === "chase" ? "rgba(255,60,60,.42)" : "rgba(255,210,70,.34)";
    ctx.fill();
  }
  function drawGuard(g) {
    ctx.fillStyle = g.delegado ? "#7a1f2b" : g.mode === "chase" ? "#ff3b3b" : "#e0574b";
    ctx.beginPath();
    ctx.arc(g.x, g.y, CELL * 0.34, 0, 6.2832);
    ctx.fill();
    if (g.delegado) {
      ctx.fillStyle = "#141c2e";
      ctx.fillRect(g.x - CELL * 0.36, g.y - CELL * 0.42, CELL * 0.72, CELL * 0.22);
      ctx.fillStyle = "#f2c14e";
      ctx.fillRect(g.x - 2, g.y - CELL * 0.4, 4, 4);
    }
    ctx.fillStyle = "#fff";
    [-1, 1].forEach(function (side) {
      ctx.beginPath();
      ctx.arc(g.x + Math.cos(g.va) * 5 + Math.cos(g.va + 1.57) * 3.5 * side, g.y + Math.sin(g.va) * 5 + Math.sin(g.va + 1.57) * 3.5 * side, 2.2, 0, 6.2832);
      ctx.fill();
    });
    if (g.mode === "chase") {
      ctx.font = "bold 14px sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("!", g.x, g.y - CELL * 0.5);
    }
  }

  function loop(now) {
    if (!game) return;
    var dt = Math.min(0.05, (now - game.last) / 1000);
    game.last = now;
    if (game.state === "play") update(dt);
    if (game) {
      draw(now);
      game.raf = requestAnimationFrame(loop);
    }
  }

  /* ---------- telas internas ---------- */
  function showOverlay(html, buttonLabel, onClick) {
    var box = D.$("maze-overlay");
    box.innerHTML = html + '<button type="button" class="btn btn--primary btn--lg" id="maze-go">' + buttonLabel + "</button>";
    var btn = D.$("maze-go");
    btn.addEventListener("click", onClick);
    btn.focus();
  }
  function intro(setup) {
    var extra = setup.delegado ? " O próprio <b>Delegado Amaral</b> está no labirinto, e ele é rápido." : "";
    showOverlay(
      "<h3>Fuja do bairro</h3><p>" + setup.guards + " guarda(s) patrulhando." + extra + " Você tem " + cfg.timeLimit + " segundos para chegar ao esconderijo verde.</p>",
      "Começar",
      function () {
        D.$("maze-overlay").innerHTML = "";
        game.state = "play";
        game.last = performance.now();
      },
    );
  }
  function end(won, reason) {
    if (game.state !== "play") return;
    game.state = "over";
    game.outcome = { won: won, timeLeftFrac: Math.max(0, game.time) / cfg.timeLimit };
    EDM.Audio.play(won ? "win" : "lose");
    var detail = game.onEnd ? game.onEnd(game.outcome) : "";
    showOverlay(
      '<h3 class="' + (won ? "is-win" : "is-lose") + '">' + (won ? "Você sumiu do mapa!" : "Você foi visto!") + "</h3><p>" + reason + "</p><p><b>" + detail + "</b></p>",
      "Continuar",
      function () {
        var resolve = game.resolve;
        var outcome = game.outcome;
        close();
        resolve(outcome);
      },
    );
  }

  /* ---------- controles ---------- */
  function onKeyDown(event) {
    if (!game) return;
    var dir = KEY_DIR[event.key];
    if (dir) {
      held[dir] = true;
      event.preventDefault();
    }
  }
  function onKeyUp(event) {
    var dir = KEY_DIR[event.key];
    if (dir && held) held[dir] = false;
  }
  function bindPad() {
    D.qsa("#maze-dpad [data-dir]").forEach(function (btn) {
      var dir = btn.dataset.dir;
      var on = function (e) {
        e.preventDefault();
        if (held) held[dir] = true;
        btn.classList.add("is-active");
      };
      var off = function () {
        if (held) held[dir] = false;
        btn.classList.remove("is-active");
      };
      btn.addEventListener("pointerdown", on);
      ["pointerup", "pointerleave", "pointercancel"].forEach(function (ev) {
        btn.addEventListener(ev, off);
      });
    });
    var stage = D.$("maze-canvas");
    stage.addEventListener("pointerdown", function (e) {
      if (!game) return;
      drag = { active: true, sx: e.clientX, sy: e.clientY, vx: 0, vy: 0 };
      stage.setPointerCapture(e.pointerId);
    });
    stage.addEventListener("pointermove", function (e) {
      if (!drag || !drag.active) return;
      var dx = e.clientX - drag.sx;
      var dy = e.clientY - drag.sy;
      var len = Math.hypot(dx, dy);
      if (len > 12) {
        drag.vx = dx / len;
        drag.vy = dy / len;
      }
      if (len > 40) {
        // joystick "flutuante": a origem acompanha o dedo
        drag.sx = e.clientX - drag.vx * 40;
        drag.sy = e.clientY - drag.vy * 40;
      }
    });
    ["pointerup", "pointercancel"].forEach(function (ev) {
      stage.addEventListener(ev, function () {
        drag = null;
      });
    });
  }

  /* setup = { guards, delegado, speedMult }; onEnd(outcome) aplica as regras e devolve o texto do efeito. */
  function play(setup, onEnd) {
    return new Promise(function (resolve) {
      cfg = EDM.CONFIG.maze;
      canvas = D.$("maze-canvas");
      ctx = canvas.getContext("2d");
      generate();
      canvas.width = cols * T;
      canvas.height = rows * T;
      ctx.imageSmoothingEnabled = false;
      player = { x: 1.5 * CELL, y: 1.5 * CELL, r: CELL * 0.28 };
      spawnGuards(setup);
      held = { up: false, down: false, left: false, right: false };
      drag = null;
      art = null;
      bg = null;
      var current = { state: "loading", time: cfg.timeLimit, speedMult: setup.speedMult, resolve: resolve, onEnd: onEnd, last: performance.now() };
      game = current;
      D.$("maze-guards").textContent = guards.length;
      D.$("maze-time").textContent = cfg.timeLimit;
      D.$("maze").hidden = false;
      D.$("maze-overlay").innerHTML = "<p>Carregando o bairro…</p>";
      // a arte carrega antes da partida; se falhar, segue com o desenho reserva (nunca trava)
      loadArt().then(function (loaded) {
        if (game !== current) return; // fechou enquanto carregava
        art = loaded;
        if (art) {
          try {
            buildBackground();
          } catch (err) {
            art = null;
            bg = null;
          }
        }
        current.state = "intro";
        intro(setup);
        current.last = performance.now();
        current.raf = requestAnimationFrame(loop);
      });
    });
  }
  function close() {
    if (game) cancelAnimationFrame(game.raf);
    game = null;
    D.$("maze").hidden = true;
    D.$("maze-overlay").innerHTML = "";
  }

  document.addEventListener("keydown", onKeyDown);
  document.addEventListener("keyup", onKeyUp);
  root.addEventListener("blur", function () {
    held = { up: false, down: false, left: false, right: false };
  });
  bindPad();
  // pré-carrega a arte do labirinto com a página já aberta (a partida espera por ela se precisar)
  root.addEventListener("load", function () {
    setTimeout(loadArt, 1500);
  });

  /* leitura/ajuste do estado interno para testes automatizados (console/Playwright) */
  function debug() {
    return { game: game, player: player, guards: guards, cols: cols, rows: rows, cell: CELL, scale: SCALE, art: !!(art && bg), grid: grid, sprites: art };
  }

  EDM.Maze = { play: play, close: close, debug: debug };
})(window);
