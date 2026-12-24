// ひとひら：スクロール = 落下。
// 1. 結晶      … 形を訪問ごとに作る。着地したらツリーのオーナメントとして端末に残す
// 2. 街並み    … 建物・窓・時計塔を作る
// 3. 積雪      … 見出しの文字の上辺をなぞり、そこに雪を積もらせる。速くスクロールすると崩れ落ちる
// 4. 音        … 風・鈴・鐘・着地の音を Web Audio で合成する（SOUND を入にした人だけ）
// 5. 空        … Canvas に星・流れ星・雪を描く
// 6. スクロール … 高度計・層ごとの進み具合（--p）・結晶の位置・窓の灯りを更新する
// 7. 時刻      … 時計塔の針を現在時刻に合わせ、25日0時に鐘を12回鳴らして街の窓をすべて灯す
//    （確認用：URL に ?now=2026-12-24T23:59:50 を付けると、その時刻から始まったことにできる）
(() => {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const TOP_ALTITUDE = 10000; // ページ上端の高度（m）
  const LANDING_START = 0.9; // ここから結晶が窓台へ向かう（ページ全体の進み具合）
  const LANDING_END = 0.985; // ここで窓台に着く
  const MELT_END = 0.998; // ここで溶けきる
  const BELL_COUNT = 12; // 0時の鐘の回数
  const BELL_INTERVAL = 2600; // 鐘と鐘の間（ミリ秒）
  const STORAGE_KEY = "hitohira:ornaments"; // 着地した結晶の保存先（localStorage）
  const SNOW_FULL_SECONDS = 22; // 見出しの雪が積もりきるまでの秒数
  const SHED_SPEED = 900; // これより速いスクロール（px/秒）で見出しの雪が崩れる
  // オーナメントを掛ける位置（index.html の .p-window__scene の座標。ツリーの影の内側）。この順に埋まっていく
  const ORNAMENT_SPOTS = [
    [250, 350], [228, 250], [300, 412], [250, 180], [188, 362], [275, 440], [290, 330], [200, 412], [250, 272],
    [332, 445], [210, 330], [272, 250], [168, 445], [312, 362], [225, 440], [250, 405], [240, 215], [320, 425],
    [232, 300], [270, 385], [180, 425], [262, 200], [268, 300], [230, 385], [250, 455],
  ];

  const root = document.documentElement;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const clamp01 = (value) => Math.min(1, Math.max(0, value));
  // 0〜1 をなめらかに立ち上げる
  const smooth = (from, to, value) => {
    const t = clamp01((value - from) / (to - from));
    return t * t * (3 - 2 * t);
  };

  // 同じ種から同じ並びを返す乱数（街並みを毎回同じ形にするため）
  const seededRandom = (seed) => {
    let state = seed;
    return () => {
      state = (state + 0x6d2b79f5) | 0;
      let t = Math.imul(state ^ (state >>> 15), 1 | state);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  // 現在時刻。?now=… があれば、開いた瞬間をその時刻とみなして進める
  const timeOffset = (() => {
    const value = new URLSearchParams(window.location.search).get("now");
    const parsed = value ? Date.parse(value) : NaN;
    return Number.isNaN(parsed) ? 0 : parsed - Date.now();
  })();
  const getNow = () => new Date(Date.now() + timeOffset);
  const isChristmasDay = (date) => date.getMonth() === 11 && date.getDate() === 25;

  const createSvg = (name, attributes) => {
    const element = document.createElementNS(SVG_NS, name);
    Object.keys(attributes).forEach((key) => element.setAttribute(key, attributes[key]));
    return element;
  };

  // ---------- 要素 ----------
  const layers = Array.from(document.querySelectorAll(".js-layer"));
  const bodies = Array.from(document.querySelectorAll(".js-reveal"));
  const ticks = Array.from(document.querySelectorAll(".js-tick"));
  const flake = document.querySelector(".js-flake");
  const crystalSvg = document.querySelector(".js-flake-crystal");
  const sill = document.querySelector(".js-sill");
  const drop = document.querySelector(".js-drop");
  const altitudeText = document.querySelector(".js-altitude");
  const layerNameText = document.querySelector(".js-layer-name");
  const canvas = document.querySelector(".js-sky");
  const context = canvas.getContext("2d");
  const townSvg = document.querySelector(".js-town");
  const ornamentGroup = document.querySelector(".js-ornaments");
  const countText = document.querySelector(".js-count");
  const againButton = document.querySelector(".js-again");
  const veil = document.querySelector(".js-veil");
  const soundButton = document.querySelector(".js-sound");
  const chime = document.querySelector(".js-chime");

  // ---------- 1. 結晶 ----------
  // 腕を1本だけ設計し、60度ずつ回して6本にする（六回対称）。
  // 枝の数・位置・長さ・角度、小枝の有無、先端の形、中心の六角形は毎回変わる
  const designCrystal = () => {
    const radius = 92;
    const fix = (value) => value.toFixed(1);
    const branchCount = 3 + Math.floor(Math.random() * 3);
    const hasTwigs = Math.random() < 0.5;
    let arm = `M0 0L0 ${-radius}`;
    for (let i = 0; i < branchCount; i += 1) {
      const position = 0.26 + (0.64 * (i + Math.random() * 0.5)) / branchCount;
      const y = -radius * position;
      const length = radius * (0.2 + Math.random() * 0.26) * (1 - position * 0.45);
      const angle = ((46 + Math.random() * 22) * Math.PI) / 180;
      const dx = Math.sin(angle) * length;
      const dy = -Math.cos(angle) * length;
      arm += `M0 ${fix(y)}l${fix(dx)} ${fix(dy)}M0 ${fix(y)}l${fix(-dx)} ${fix(dy)}`;
      // 枝の中ほどから、腕と平行に伸びる小枝
      if (hasTwigs && length > radius * 0.2) {
        const twig = length * 0.34;
        arm += `M${fix(dx * 0.55)} ${fix(y + dy * 0.55)}l0 ${fix(-twig)}M${fix(-dx * 0.55)} ${fix(y + dy * 0.55)}l0 ${fix(-twig)}`;
      }
    }
    // 先端：何もなし／V字／ひし形
    const tip = Math.floor(Math.random() * 3);
    if (tip === 1) arm += `M0 ${fix(-radius + 11)}l7 -9M0 ${fix(-radius + 11)}l-7 -9`;
    if (tip === 2) arm += `M0 ${-radius}l5 7l-5 7l-5 -7z`;

    const hexagon = (size) => {
      const points = [];
      for (let i = 0; i < 6; i += 1) {
        const angle = (i * 60 * Math.PI) / 180;
        points.push(`${fix(Math.sin(angle) * size)},${fix(-Math.cos(angle) * size)}`);
      }
      return points.join(" ");
    };
    const plates = [];
    if (Math.random() < 0.75) plates.push(hexagon(radius * (0.13 + Math.random() * 0.13)));
    if (Math.random() < 0.35) plates.push(hexagon(radius * (0.34 + Math.random() * 0.1)));
    return { arm, plates };
  };

  // pathLength=1 にしておくと、CSS の stroke-dashoffset で「線が伸びる」動きを長さに関係なく書ける
  const drawCrystal = (design) => {
    crystalSvg.textContent = "";
    for (let i = 0; i < 6; i += 1) {
      crystalSvg.appendChild(createSvg("path", { class: "l-flake__arm", d: design.arm, transform: `rotate(${i * 60})`, pathLength: 1 }));
    }
    design.plates.forEach((points) => {
      crystalSvg.appendChild(createSvg("polygon", { class: "l-flake__plate", points, pathLength: 1 }));
    });
  };

  // 保存してあるオーナメント { count: これまでの総数, list: ツリーに掛かっている結晶 }
  const loadOrnaments = () => {
    try {
      const saved = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || "null");
      if (saved && Array.isArray(saved.list) && typeof saved.count === "number") {
        saved.list = saved.list.filter((item) => item && typeof item.arm === "string" && Array.isArray(item.plates));
        return saved;
      }
    } catch (error) {
      // 保存領域が使えない設定のとき（プライベートブラウズなど）は、その場かぎりで動かす
    }
    return { count: 0, list: [] };
  };
  const saveOrnaments = (ornaments) => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(ornaments));
    } catch (error) {
      // 同上。保存できなくても、この回のツリーには掛かる
    }
  };

  const renderOrnaments = (ornaments, newestIsNew) => {
    ornamentGroup.textContent = "";
    ornaments.list.forEach((design, index) => {
      const [x, y] = ORNAMENT_SPOTS[index % ORNAMENT_SPOTS.length];
      const group = createSvg("g", { transform: `translate(${x} ${y}) scale(0.15)` });
      const isNew = newestIsNew && index === ornaments.list.length - 1;
      for (let i = 0; i < 6; i += 1) {
        group.appendChild(createSvg("path", { class: isNew ? "p-window__ornament is-new" : "p-window__ornament", d: design.arm, transform: `rotate(${i * 60})` }));
      }
      ornamentGroup.appendChild(group);
    });
    countText.textContent = ornaments.count > 0 ? `この窓辺に降りた雪は、${ornaments.count.toLocaleString("ja-JP")} 片。` : "";
  };

  let crystal = designCrystal();
  let landed = false; // いまの結晶がもう着地したか（1つの結晶でオーナメントは1つだけ）
  const ornaments = loadOrnaments();
  drawCrystal(crystal);
  renderOrnaments(ornaments, false);

  // ---------- 2. 街並み ----------
  // 奥の列 → 時計塔 → 手前の列の順に建てる（手前の建物が塔の足元を隠す）。
  // 窓ごとに「層をどこまで降りたら灯るか」（threshold）を持たせ、小さい順に並べて返す
  const buildTown = (svg, everyoneHome) => {
    const width = 1440;
    const height = 600;
    const random = seededRandom(1224);
    const windows = [];

    // 時計塔。SP は中央の幅 450 ほどしか見えないので、中央（720）の少し右に建てる
    const addTower = () => {
      const centerX = 820;
      const faceY = 176;
      svg.appendChild(createSvg("rect", { class: "p-town__building", x: centerX - 42, y: 236, width: 84, height: height - 236 }));
      svg.appendChild(createSvg("rect", { class: "p-town__building", x: centerX - 36, y: 118, width: 72, height: 124 }));
      svg.appendChild(createSvg("polygon", { class: "p-town__building", points: `${centerX - 42},118 ${centerX},34 ${centerX + 42},118` }));
      svg.appendChild(createSvg("polyline", { class: "p-town__snow p-town__snow--line", points: `${centerX - 41},117 ${centerX},35 ${centerX + 41},117` }));
      svg.appendChild(createSvg("circle", { class: "p-town__clock", cx: centerX, cy: faceY, r: 29 }));
      for (let i = 0; i < 12; i += 1) {
        const inner = i % 3 === 0 ? 21 : 24;
        svg.appendChild(createSvg("line", { class: "p-town__tick", x1: centerX, y1: faceY - inner, x2: centerX, y2: faceY - 26.5, transform: `rotate(${i * 30} ${centerX} ${faceY})` }));
      }
      const hour = createSvg("line", { class: "p-town__hand", x1: centerX, y1: faceY, x2: centerX, y2: faceY - 14 });
      const minute = createSvg("line", { class: "p-town__hand p-town__hand--minute", x1: centerX, y1: faceY, x2: centerX, y2: faceY - 21 });
      svg.appendChild(hour);
      svg.appendChild(minute);
      return { centerX, faceY, hour, minute };
    };

    const addRow = (isFar) => {
      let x = isFar ? -30 : -10;
      const buildingClass = isFar ? "p-town__building p-town__building--far" : "p-town__building";
      const snowClass = isFar ? "p-town__snow p-town__snow--far" : "p-town__snow";
      while (x < width) {
        const buildingWidth = 46 + random() * (isFar ? 70 : 90);
        const buildingHeight = isFar ? 240 + random() * 250 : 110 + random() * 230;
        const top = height - buildingHeight;
        svg.appendChild(createSvg("rect", { class: buildingClass, x: x.toFixed(1), y: top.toFixed(1), width: buildingWidth.toFixed(1), height: buildingHeight.toFixed(1) }));
        // 三角屋根（ときどき）。屋根には雪を載せる
        if (random() < 0.35) {
          const roofHeight = 16 + random() * 26;
          const points = `${x.toFixed(1)},${top.toFixed(1)} ${(x + buildingWidth / 2).toFixed(1)},${(top - roofHeight).toFixed(1)} ${(x + buildingWidth).toFixed(1)},${top.toFixed(1)}`;
          svg.appendChild(createSvg("polygon", { class: buildingClass, points }));
          svg.appendChild(createSvg("polyline", { class: `${snowClass} p-town__snow--line`, points }));
        } else {
          svg.appendChild(createSvg("rect", { class: snowClass, x: (x - 1).toFixed(1), y: (top - 2.5).toFixed(1), width: (buildingWidth + 2).toFixed(1), height: 4.5, rx: 2 }));
        }
        const columns = Math.floor((buildingWidth - 14) / 16);
        const rows = Math.floor((buildingHeight - 20) / 24);
        const offsetX = (buildingWidth - (columns * 16 - 9)) / 2;
        for (let row = 0; row < rows; row += 1) {
          for (let column = 0; column < columns; column += 1) {
            if (random() < 0.3) continue;
            // 灯りの色：ほとんどは電球色、ときどき白っぽい部屋、まれにテレビの青
            const kind = random();
            const colorClass = kind < 0.07 ? " p-town__window--cool" : kind < 0.2 ? " p-town__window--pale" : "";
            const element = createSvg("rect", {
              class: `p-town__window${colorClass}`,
              x: (x + offsetX + column * 16).toFixed(1),
              y: (top + 14 + row * 24).toFixed(1),
              width: 7,
              height: 11,
            });
            svg.appendChild(element);
            // 2割弱の窓は最後まで灯らない（留守の家）。25日は全員が家にいるので、ほかの窓と同じように灯る
            const away = random() < 0.18;
            const homeThreshold = 0.12 + random() * 0.7;
            windows.push({ element, threshold: away && !everyoneHome ? 2 : homeThreshold });
          }
        }
        x += buildingWidth + (random() < 0.25 ? 6 + random() * 14 : 0);
      }
    };

    addRow(true);
    const clock = addTower();
    addRow(false);
    return { windows: windows.sort((a, b) => a.threshold - b.threshold), clock };
  };

  const town = buildTown(townSvg, isChristmasDay(getNow()));
  const townWindows = town.windows;
  const townLayer = townSvg.closest(".js-layer");
  const skyLayer = document.querySelector("#sky");
  let litCount = 0;
  let celebrating = false; // 0時の鐘が鳴ったあと。窓はスクロールに関係なくすべて灯ったままにする

  // ---------- 3. 積雪 ----------
  // 見出しを同じ書体で見えない Canvas に描き、縦に走査して「上が空いている面」（文字の上辺や横画の上）を拾う。
  // その面ごとに雪の高さの上限を決め、時間とともに積もらせる。描くのは見出しに重ねた Canvas
  const createSnowCap = (heading) => {
    const capCanvas = document.createElement("canvas");
    capCanvas.className = "c-snowcap__canvas";
    capCanvas.setAttribute("aria-hidden", "true");
    heading.appendChild(capCanvas);
    const capContext = capCanvas.getContext("2d");
    const revealTarget = heading.closest(".js-reveal");

    let surfaces = []; // { x, y, max }（Canvas のピクセル単位）
    let particles = []; // 崩れ落ちる雪
    let amount = 0; // 0 = 積もっていない、1 = 積もりきった
    let ratio = 1;
    let inView = false;
    let drawnAmount = -1;

    const build = () => {
      const rect = heading.getBoundingClientRect();
      const style = window.getComputedStyle(heading);
      const fontSize = parseFloat(style.fontSize);
      if (!rect.width || !fontSize) return;
      ratio = Math.min(window.devicePixelRatio || 1, 2);
      // 雪が積もる分だけ上に、崩れた雪が落ちる分だけ下に、Canvas を見出しより広げる
      const padTop = fontSize * 0.5;
      const padBottom = fontSize * 1.6;
      const padSide = fontSize * 0.3;
      const cssWidth = rect.width + padSide * 2;
      const cssHeight = rect.height + padTop + padBottom;
      capCanvas.style.width = `${cssWidth}px`;
      capCanvas.style.height = `${cssHeight}px`;
      capCanvas.style.left = `${-padSide}px`;
      capCanvas.style.top = `${-padTop}px`;
      capCanvas.width = Math.ceil(cssWidth * ratio);
      capCanvas.height = Math.ceil(cssHeight * ratio);

      // 画面の文字と同じ位置に、1文字ずつ描く（位置は Range で実際の文字の箱を測る）
      const offscreen = document.createElement("canvas");
      offscreen.width = capCanvas.width;
      offscreen.height = capCanvas.height;
      const offContext = offscreen.getContext("2d", { willReadFrequently: true });
      offContext.font = `${style.fontWeight} ${fontSize * ratio}px ${style.fontFamily}`;
      offContext.textBaseline = "alphabetic";
      const ascent = offContext.measureText("雪").fontBoundingBoxAscent || fontSize * ratio * 0.88;
      const range = document.createRange();
      heading.childNodes.forEach((node) => {
        if (node.nodeType !== Node.TEXT_NODE) return;
        for (let i = 0; i < node.length; i += 1) {
          const character = node.data[i];
          if (!character.trim()) continue;
          range.setStart(node, i);
          range.setEnd(node, i + 1);
          const box = range.getBoundingClientRect();
          if (!box.width) continue;
          offContext.fillText(character, (box.left - rect.left + padSide) * ratio, (box.top - rect.top + padTop) * ratio + ascent);
        }
      });

      const { width, height } = offscreen;
      const pixels = offContext.getImageData(0, 0, width, height).data;
      const minGap = fontSize * ratio * 0.14; // これより狭いすき間の下には積もらせない
      const capMax = fontSize * ratio * 0.26; // 雪の高さの上限
      const taperLength = fontSize * ratio * 0.14; // 面の両端で雪を丸く低くする幅
      const maxStep = 2 * ratio; // 隣の列と高さがこれ以内なら、同じ面の続きとみなす

      // 列ごとに「空 → 文字」に変わる点を拾い、隣の列とつないで面（run）にする
      const runs = [];
      let previous = [];
      for (let x = 0; x < width; x += 1) {
        const current = [];
        let gap = Infinity; // いちばん上は空に開いている
        let inside = false;
        for (let y = 0; y < height; y += 1) {
          const solid = pixels[(y * width + x) * 4 + 3] > 100;
          if (solid && !inside) {
            if (gap >= minGap) {
              const point = { x, y, max: Math.min(capMax, gap * 0.6) };
              const neighbor = previous.find((item) => Math.abs(item.point.y - y) <= maxStep);
              const run = neighbor ? neighbor.run : [];
              if (!neighbor) runs.push(run);
              run.push(point);
              current.push({ point, run });
            }
            inside = true;
          } else if (!solid && inside) {
            inside = false;
            gap = 0;
          }
          if (!solid) gap += 1;
        }
        previous = current;
      }

      // 面の端は低く、急な斜面は薄く、ところどころ盛り上げる
      surfaces = [];
      runs.forEach((run, runIndex) => {
        if (run.length < 3 * ratio) return;
        run.forEach((point, index) => {
          const fromEnd = Math.min(index, run.length - 1 - index) + 1;
          const taper = Math.sqrt(Math.min(1, fromEnd / taperLength));
          const before = run[Math.max(0, index - 2)];
          const after = run[Math.min(run.length - 1, index + 2)];
          const slope = Math.abs(after.y - before.y) / Math.max(1, after.x - before.x);
          const flatness = Math.min(1, Math.max(0.12, 1 - slope * 0.75));
          const lump = 0.78 + 0.22 * Math.sin((index / ratio) * 0.11 + runIndex * 1.7);
          surfaces.push({ x: point.x, y: point.y, max: point.max * taper * flatness * lump });
        });
      });
      particles = [];
      drawnAmount = -1;
    };

    const draw = () => {
      capContext.clearRect(0, 0, capCanvas.width, capCanvas.height);
      const eased = Math.pow(amount, 0.8);
      capContext.globalAlpha = 1;
      const shadeHeight = 1.6 * ratio;
      for (let i = 0; i < surfaces.length; i += 1) {
        const surface = surfaces[i];
        const snowHeight = surface.max * eased;
        if (snowHeight < 0.4) continue;
        capContext.fillStyle = "#ffffff";
        capContext.fillRect(surface.x, surface.y - snowHeight, 1, snowHeight + 1);
        // 雪のいちばん下に薄い影を入れて、文字（やや青みのある白）と雪の境目を見せる
        if (snowHeight > shadeHeight * 1.5) {
          capContext.fillStyle = "#9fadd0";
          capContext.fillRect(surface.x, surface.y - shadeHeight * 0.4, 1, shadeHeight);
        }
      }
      capContext.fillStyle = "#ffffff";
      particles.forEach((particle) => {
        capContext.globalAlpha = Math.min(1, particle.life * 1.5);
        capContext.beginPath();
        capContext.arc(particle.x, particle.y, particle.radius, 0, Math.PI * 2);
        capContext.fill();
      });
      capContext.globalAlpha = 1;
      drawnAmount = amount;
    };

    const update = (deltaTime, scrollSpeed) => {
      if (!inView || surfaces.length === 0) return;
      const revealed = !revealTarget || !revealTarget.classList.contains("is-waiting");
      if (scrollSpeed > SHED_SPEED && amount > 0.02) {
        // 速く動かすほど、たくさん崩れる
        const shedRate = Math.min(8, 2 + (scrollSpeed - SHED_SPEED) / 400);
        const lost = amount * (1 - Math.exp(-deltaTime * shedRate));
        const before = Math.pow(amount, 0.8);
        amount -= lost;
        if (!reduceMotion) {
          const spawn = Math.min(40, Math.round(lost * 500));
          for (let i = 0; i < spawn && particles.length < 160; i += 1) {
            const surface = surfaces[Math.floor(Math.random() * surfaces.length)];
            if (surface.max * before < 1) continue;
            particles.push({
              x: surface.x,
              y: surface.y - surface.max * before * Math.random(),
              velocityX: (Math.random() - 0.5) * 50 * ratio,
              velocityY: Math.random() * 30 * ratio,
              radius: (0.6 + Math.random() * 1.3) * ratio,
              life: 0.7 + Math.random() * 0.5,
            });
          }
        }
      } else if (revealed && amount < 1) {
        amount = Math.min(1, amount + deltaTime / SNOW_FULL_SECONDS);
      }
      particles.forEach((particle) => {
        particle.velocityY += 520 * ratio * deltaTime;
        particle.x += particle.velocityX * deltaTime;
        particle.y += particle.velocityY * deltaTime;
        particle.life -= deltaTime;
      });
      const hadParticles = particles.length > 0;
      particles = particles.filter((particle) => particle.life > 0 && particle.y < capCanvas.height);
      if (hadParticles || Math.abs(amount - drawnAmount) > 0.002) draw();
    };

    if ("IntersectionObserver" in window) {
      new IntersectionObserver((entries) => {
        inView = entries[entries.length - 1].isIntersecting;
      }).observe(heading);
    } else {
      inView = true;
    }

    return { build, update };
  };

  const snowCaps = Array.from(document.querySelectorAll(".js-snowcap")).map(createSnowCap);
  const buildSnowCaps = () => snowCaps.forEach((cap) => cap.build());

  // ---------- 4. 音 ----------
  // すべて合成音。SOUND を入にするまで AudioContext も作らない
  const sound = { context: null, on: false, master: null, windGain: null, windFilter: null };

  const startAudio = () => {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return;
    if (!sound.context) {
      const audio = new AudioContextClass();
      sound.context = audio;
      sound.master = audio.createGain();
      sound.master.connect(audio.destination);

      // 風：低くこもった雑音をループさせ、フィルターの高さと音量を降り方に合わせて動かす
      const length = audio.sampleRate * 3;
      const buffer = audio.createBuffer(1, length, audio.sampleRate);
      const data = buffer.getChannelData(0);
      let last = 0;
      for (let i = 0; i < length; i += 1) {
        last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
        data[i] = last * 3.5;
      }
      const source = audio.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      sound.windFilter = audio.createBiquadFilter();
      sound.windFilter.type = "lowpass";
      sound.windFilter.frequency.value = 400;
      sound.windGain = audio.createGain();
      sound.windGain.gain.value = 0;
      source.connect(sound.windFilter);
      sound.windFilter.connect(sound.windGain);
      sound.windGain.connect(sound.master);
      source.start();
    }
    sound.context.resume();
  };

  // 1つの音（正弦波など）を、立ち上がってから decay 秒で消えるように鳴らす
  const playTone = (frequency, level, decay, start, destination, type) => {
    const audio = sound.context;
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.type = type || "sine";
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(level, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + decay);
    oscillator.connect(gain);
    gain.connect(destination);
    oscillator.start(start);
    oscillator.stop(start + decay + 0.1);
  };

  // 鐘：低い基音に、鐘らしい少しずれた倍音を重ねて、それぞれ別の長さで消えていく
  const BELL_PARTIALS = [
    // [基音に対する高さの比, 大きさ, 消えるまでの秒数]
    [0.5, 0.5, 7],
    [1, 1, 6],
    [1.19, 0.6, 4.5],
    [1.5, 0.45, 3.5],
    [2, 0.5, 3],
    [2.51, 0.25, 2.2],
    [3.01, 0.18, 1.6],
  ];
  const strikeBell = (volume) => {
    if (!sound.on || !sound.context) return;
    const start = sound.context.currentTime + 0.02;
    BELL_PARTIALS.forEach(([ratio, level, decay]) => playTone(196 * ratio, level * volume, decay, start, sound.master));
  };

  // 鈴：高く短い音を、左から右へ移しながら続けて鳴らす（そりが月の前を横切るとき）
  const playSleighBells = () => {
    if (!sound.on || !sound.context) return;
    const audio = sound.context;
    const start = audio.currentTime + 0.05;
    for (let i = 0; i < 12; i += 1) {
      const time = start + i * 0.17 + (i % 2 ? 0.025 : 0);
      let destination = sound.master;
      if (audio.createStereoPanner) {
        const panner = audio.createStereoPanner();
        panner.pan.value = -0.7 + (1.4 * i) / 11;
        panner.connect(sound.master);
        destination = panner;
      }
      const accent = i % 2 ? 0.55 : 1;
      [2637, 3520, 4186, 5274].forEach((frequency, index) => {
        const detune = 1 + (Math.random() - 0.5) * 0.012;
        playTone(frequency * detune, (0.016 * accent) / (index + 1), 0.24, time, destination, "triangle");
      });
    }
  };

  // 着地：高く澄んだ音をひとつ
  const playLanding = () => {
    if (!sound.on || !sound.context) return;
    const start = sound.context.currentTime + 0.02;
    playTone(1760, 0.045, 1.8, start, sound.master);
    playTone(2637, 0.025, 1.4, start + 0.09, sound.master);
    playTone(3520, 0.012, 1.1, start + 0.18, sound.master);
  };

  // 風の強さ：成層圏は無音、雲に入ると鳴りはじめ、地上に近づくほど静かになる。速く降りるほど強くなる
  const updateWind = (progress, scrollSpeed) => {
    if (!sound.context || !sound.windGain) return;
    const now = sound.context.currentTime;
    const base = sound.on ? smooth(0.14, 0.3, progress) * 0.05 - smooth(0.5, 0.95, progress) * 0.042 : 0;
    const rush = sound.on ? Math.min(1, scrollSpeed / 3500) : 0;
    sound.windGain.gain.setTargetAtTime(base + rush * 0.06 * smooth(0.1, 0.25, progress), now, 0.35);
    sound.windFilter.frequency.setTargetAtTime(380 + rush * 1100, now, 0.35);
  };

  soundButton.addEventListener("click", () => {
    sound.on = !sound.on;
    if (sound.on) {
      startAudio();
      strikeBell(0.05); // 入ったことが分かるよう、小さく一度だけ鳴らす
    }
    soundButton.classList.toggle("is-on", sound.on);
    soundButton.setAttribute("aria-pressed", String(sound.on));
    soundButton.textContent = sound.on ? "SOUND ON" : "SOUND OFF";
  });

  // ---------- 5. 空（Canvas） ----------
  // 位置は画面に対する割合（0〜1）で持ち、描くときに画面の大きさを掛ける
  const stars = Array.from({ length: 260 }, (unused, index) => ({
    x: Math.random(),
    y: Math.random(),
    radius: 0.4 + Math.random() * 1.1,
    phase: Math.random() * Math.PI * 2,
    speed: 0.4 + Math.random() * 1.4,
    glint: index < 14, // 十字の光芒を付ける明るい星
  }));
  const snow = Array.from({ length: 190 }, () => ({
    x: Math.random(),
    y: Math.random(),
    depth: 0.3 + Math.random() * 0.7, // 1 に近いほど手前（大きく・速い）
    phase: Math.random() * Math.PI * 2,
  }));
  let shootingStar = null; // { x, y, life }
  let nextShootingStar = 4 + Math.random() * 5; // 次の流れ星までの秒数

  let viewWidth = 0;
  let viewHeight = 0;
  const resizeCanvas = () => {
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    viewWidth = window.innerWidth;
    viewHeight = window.innerHeight;
    canvas.width = Math.round(viewWidth * ratio);
    canvas.height = Math.round(viewHeight * ratio);
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
  };

  const drawSky = (time, deltaTime, progress, scrollY, scrollDelta) => {
    context.clearRect(0, 0, viewWidth, viewHeight);

    // 星：成層圏で見え、雲に入ると消える。降りるにつれてゆっくり上へ流れる
    const starAlpha = 1 - smooth(0.1, 0.24, progress);
    if (starAlpha > 0.01) {
      context.fillStyle = "#ffffff";
      context.strokeStyle = "#ffffff";
      context.lineWidth = 0.6;
      stars.forEach((star) => {
        const twinkle = reduceMotion ? 0.8 : 0.55 + 0.45 * Math.sin(time * star.speed + star.phase);
        const x = star.x * viewWidth;
        const y = (((star.y * viewHeight - scrollY * 0.04) % viewHeight) + viewHeight) % viewHeight;
        context.globalAlpha = starAlpha * twinkle;
        context.beginPath();
        context.arc(x, y, star.glint ? star.radius + 0.5 : star.radius, 0, Math.PI * 2);
        context.fill();
        if (star.glint) {
          const reach = 5 + twinkle * 5;
          context.globalAlpha = starAlpha * twinkle * 0.6;
          context.beginPath();
          context.moveTo(x - reach, y);
          context.lineTo(x + reach, y);
          context.moveTo(x, y - reach);
          context.lineTo(x, y + reach);
          context.stroke();
        }
      });

      // 流れ星：ときどき、右上から左下へ短く走る
      if (!reduceMotion) {
        nextShootingStar -= deltaTime;
        if (!shootingStar && nextShootingStar <= 0) {
          shootingStar = { x: 0.35 + Math.random() * 0.6, y: Math.random() * 0.35, life: 1 };
          nextShootingStar = 7 + Math.random() * 9;
        }
        if (shootingStar) {
          shootingStar.life -= deltaTime * 1.4;
          shootingStar.x -= deltaTime * 0.42;
          shootingStar.y += deltaTime * 0.2;
          const headX = shootingStar.x * viewWidth;
          const headY = shootingStar.y * viewHeight;
          const tail = Math.min(viewWidth, 900) * 0.16;
          const gradient = context.createLinearGradient(headX, headY, headX + tail, headY - tail * 0.48);
          gradient.addColorStop(0, "rgba(255, 255, 255, 0.95)");
          gradient.addColorStop(1, "rgba(255, 255, 255, 0)");
          context.globalAlpha = starAlpha * Math.sin(Math.max(0, shootingStar.life) * Math.PI);
          context.strokeStyle = gradient;
          context.lineWidth = 1.4;
          context.beginPath();
          context.moveTo(headX, headY);
          context.lineTo(headX + tail, headY - tail * 0.48);
          context.stroke();
          if (shootingStar.life <= 0) shootingStar = null;
        }
      }
    }

    // 雪：雲の中から増えていく。自分（結晶）のほうが速く落ちるので、スクロールした分だけ上へ流れる
    const snowAmount = smooth(0.2, 0.5, progress);
    if (snowAmount > 0.01) {
      context.fillStyle = "#f4f7ff";
      const visibleCount = Math.round(snow.length * snowAmount);
      for (let i = 0; i < visibleCount; i += 1) {
        const piece = snow[i];
        if (!reduceMotion) {
          piece.y += (0.025 + 0.07 * piece.depth) * deltaTime;
          piece.x += Math.sin(time * 0.6 + piece.phase) * 0.012 * deltaTime;
        }
        piece.y -= (scrollDelta / viewHeight) * piece.depth * 0.6;
        piece.y = ((piece.y % 1) + 1) % 1;
        piece.x = ((piece.x % 1) + 1) % 1;
        context.globalAlpha = (0.25 + 0.6 * piece.depth) * snowAmount;
        context.beginPath();
        context.arc(piece.x * viewWidth, piece.y * viewHeight, 0.8 + piece.depth * 2.2, 0, Math.PI * 2);
        context.fill();
      }
    }
    context.globalAlpha = 1;
  };

  // ---------- 6. スクロール連動 ----------
  // 位置はページの上端からの距離で覚えておき（resize のたびに測り直す）、スクロールのたびに要素を測らない
  const metrics = { layers: [], bodies: [], sillTop: 0, flakeSize: 0, scrollable: 1 };
  const measure = () => {
    const scrollY = window.scrollY;
    metrics.scrollable = Math.max(1, root.scrollHeight - viewHeight);
    metrics.layers = layers.map((layer) => {
      const rect = layer.getBoundingClientRect();
      return { top: rect.top + scrollY, height: rect.height };
    });
    metrics.bodies = bodies.map((body) => {
      const rect = body.getBoundingClientRect();
      return { left: rect.left, right: rect.right, top: rect.top + scrollY, bottom: rect.bottom + scrollY };
    });
    metrics.sillTop = sill.getBoundingClientRect().top + scrollY;
    metrics.flakeSize = flake.offsetWidth;
    // 高度計の目盛り：それぞれの層に入る瞬間（層の上端が画面中央に来る）の進み具合
    ticks.forEach((tick, index) => {
      const layer = metrics.layers[index];
      if (!layer) return;
      tick.style.setProperty("--tick", clamp01((layer.top - viewHeight / 2) / metrics.scrollable).toFixed(4));
    });
  };

  let progress = 0;
  let currentLayerIndex = -1;
  let sleighPassing = false;
  let flakeDim = 0; // 本文と重なっているとき 1 に近づく（結晶を薄くして文字を読ませる）
  let flakeDimTarget = 0;

  const land = () => {
    landed = true;
    ornaments.count += 1;
    ornaments.list.push(crystal);
    if (ornaments.list.length > ORNAMENT_SPOTS.length) ornaments.list.shift();
    saveOrnaments(ornaments);
    renderOrnaments(ornaments, true);
    playLanding();
  };

  // なめらかに追従させたスクロール位置（smoothY）から、画面の状態を決める
  const applyScroll = (smoothY) => {
    progress = clamp01(smoothY / metrics.scrollable);
    root.style.setProperty("--progress", progress.toFixed(4));
    altitudeText.textContent = Math.round(TOP_ALTITUDE * (1 - progress)).toLocaleString("en-US");

    const center = smoothY + viewHeight / 2;
    layers.forEach((layer, index) => {
      const { top, height } = metrics.layers[index];
      const layerProgress = clamp01((center - top) / height);
      layer.style.setProperty("--p", layerProgress.toFixed(4));

      if (top <= center && top + height > center && index !== currentLayerIndex) {
        currentLayerIndex = index;
        layerNameText.textContent = layer.dataset.layerName;
        ticks.forEach((tick, tickIndex) => tick.classList.toggle("is-current", tickIndex === index));
      }

      // 街の窓：灯る順に並べてあるので、境目の番号だけ動かす
      if (layer === townLayer && !celebrating) {
        while (litCount < townWindows.length && townWindows[litCount].threshold <= layerProgress) {
          townWindows[litCount].element.classList.add("is-lit");
          litCount += 1;
        }
        while (litCount > 0 && townWindows[litCount - 1].threshold > layerProgress) {
          litCount -= 1;
          townWindows[litCount].element.classList.remove("is-lit");
        }
      }

      // そりが月の前を通る区間に入った瞬間に、鈴を鳴らす
      if (layer === skyLayer) {
        const passing = layerProgress > 0.42 && layerProgress < 0.68;
        if (passing && !sleighPassing) playSleighBells();
        sleighPassing = passing;
      }
    });

    // 結晶（画面中央の正方形）が本文とどれだけ重なっているか
    const half = metrics.flakeSize / 2;
    const flakeLeft = viewWidth / 2 - half;
    const flakeTop = center - half;
    let overlap = 0;
    metrics.bodies.forEach((body) => {
      const overlapX = Math.min(body.right, flakeLeft + half * 2) - Math.max(body.left, flakeLeft);
      const overlapY = Math.min(body.bottom, flakeTop + half * 2) - Math.max(body.top, flakeTop);
      if (overlapX > 0 && overlapY > 0) overlap = Math.max(overlap, (overlapX * overlapY) / (half * half * 4));
    });
    flakeDimTarget = clamp01(overlap * 2.2);

    drop.classList.toggle("is-visible", progress >= MELT_END);
    if (progress >= MELT_END && !landed) land();
  };

  // 結晶：ふだんは画面中央でゆれる。最後は窓台の雪の上へ降りて、小さくなって溶ける
  const updateFlake = (time, deltaTime, scrollY) => {
    const landing = smooth(LANDING_START, LANDING_END, progress);
    const scale = 1 - 0.7 * landing;
    const size = metrics.flakeSize;
    // 窓台は実際のスクロール位置で動くので、追従中の位置ではなく実際の位置から求める
    const targetY = metrics.sillTop - scrollY - size * scale * 0.42 - viewHeight / 2;
    const sway = reduceMotion ? 0 : Math.sin(time * 0.6) * size * 0.06 * (1 - landing);
    const wobble = reduceMotion ? 0 : Math.sin(time * 0.4) * 6 * (1 - landing);
    flakeDim += (flakeDimTarget - flakeDim) * Math.min(1, deltaTime * 5);

    flake.style.setProperty("--flake-x", `${sway.toFixed(2)}px`);
    flake.style.setProperty("--flake-y", `${(targetY * landing).toFixed(2)}px`);
    flake.style.setProperty("--flake-rotate", `${(progress * 540 + wobble).toFixed(2)}deg`);
    flake.style.setProperty("--flake-scale", scale.toFixed(4));
    const melt = smooth(LANDING_END, MELT_END, progress);
    flake.style.setProperty("--flake-opacity", ((1 - melt) * (1 - 0.72 * flakeDim)).toFixed(3));
  };

  // 本文は画面に入ったらふわっと出す
  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          entry.target.classList.remove("is-waiting");
          observer.unobserve(entry.target);
        });
      },
      { threshold: 0.2 },
    );
    bodies.forEach((element) => {
      element.classList.add("is-waiting");
      observer.observe(element);
    });
  }

  // 「もう一度、空から」：暗転している間に上へ戻り、新しい結晶に作り替える
  let smoothY = window.scrollY;
  let needsApply = true;
  againButton.addEventListener("click", () => {
    veil.classList.add("is-visible");
    window.setTimeout(
      () => {
        window.scrollTo(0, 0);
        smoothY = 0;
        crystal = designCrystal();
        drawCrystal(crystal);
        landed = false;
        needsApply = true;
        window.setTimeout(() => veil.classList.remove("is-visible"), 150);
      },
      reduceMotion ? 0 : 750,
    );
  });

  // ---------- 7. 時計塔と0時の鐘 ----------
  const updateClock = (now) => {
    const minutes = now.getMinutes() + now.getSeconds() / 60;
    const hours = (now.getHours() % 12) + minutes / 60;
    const { centerX, faceY, hour, minute } = town.clock;
    hour.setAttribute("transform", `rotate(${(hours * 30).toFixed(2)} ${centerX} ${faceY})`);
    minute.setAttribute("transform", `rotate(${(minutes * 6).toFixed(2)} ${centerX} ${faceY})`);
  };

  // 文字盤から広がる波紋
  const addRing = () => {
    const ring = createSvg("circle", { class: "p-town__ring", cx: town.clock.centerX, cy: town.clock.faceY, r: 29 });
    ring.addEventListener("animationend", () => ring.remove());
    townSvg.appendChild(ring);
  };

  // 0時の鐘：12回鳴らし、そのたびにまだ暗い窓を順不同で灯していく。12回目ですべて灯る
  const ringMidnight = () => {
    if (celebrating) return;
    celebrating = true;
    const dark = townWindows.filter((item) => !item.element.classList.contains("is-lit"));
    for (let i = dark.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      [dark[i], dark[j]] = [dark[j], dark[i]];
    }
    chime.textContent = "0時の鐘が鳴っています。メリークリスマス。";
    chime.classList.add("is-visible");

    let count = 0;
    const strike = () => {
      count += 1;
      strikeBell(0.14);
      addRing();
      const amount = Math.ceil(dark.length / (BELL_COUNT + 1 - count));
      dark.splice(0, amount).forEach((item) => item.element.classList.add("is-lit"));
      if (count < BELL_COUNT) {
        window.setTimeout(strike, BELL_INTERVAL);
      } else {
        window.setTimeout(() => chime.classList.remove("is-visible"), 6000);
      }
    };
    strike();
  };

  // 1秒ごとに針を進め、24日から25日に変わった瞬間（開いたまま0時をまたいだとき）だけ鐘を鳴らす。
  // 裏のタブで止まっていて、戻ったときに0時を1分以上過ぎていたら鳴らさない
  let previousNow = getNow();
  updateClock(previousNow);
  window.setInterval(() => {
    const now = getNow();
    updateClock(now);
    const sinceMidnight = now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
    if (!isChristmasDay(previousNow) && isChristmasDay(now) && sinceMidnight < 60) ringMidnight();
    previousNow = now;
  }, 1000);

  // ---------- 毎コマの処理 ----------
  let lastTime = 0;
  let lastScrollY = window.scrollY;
  let lastSmoothY = smoothY;
  let scrollSpeed = 0; // px/秒（ならした値）
  const frame = (milliseconds) => {
    const time = milliseconds / 1000;
    const deltaTime = Math.min(0.05, Math.max(0.001, time - lastTime));
    lastTime = time;

    const scrollY = window.scrollY;
    scrollSpeed += (Math.abs(scrollY - lastScrollY) / deltaTime - scrollSpeed) * 0.25;
    lastScrollY = scrollY;

    // スクロール位置に少し遅れて追いつく（動きが止まるときに、すっと落ち着く）
    if (reduceMotion || Math.abs(scrollY - smoothY) < 0.1) {
      smoothY = scrollY;
    } else {
      smoothY += (scrollY - smoothY) * (1 - Math.exp(-deltaTime * 9));
    }
    if (smoothY !== lastSmoothY || needsApply) {
      applyScroll(smoothY);
      needsApply = false;
    }
    const scrollDelta = smoothY - lastSmoothY;
    lastSmoothY = smoothY;

    updateFlake(time, deltaTime, scrollY);
    drawSky(time, deltaTime, progress, smoothY, scrollDelta);
    snowCaps.forEach((cap) => cap.update(deltaTime, scrollSpeed));
    updateWind(progress, scrollSpeed);
    window.requestAnimationFrame(frame);
  };

  // 画面の大きさが変わったら測り直す（見出しの雪は少し待ってから作り直す）
  let resizeTimer = 0;
  const refresh = () => {
    resizeCanvas();
    measure();
    needsApply = true;
  };
  window.addEventListener("resize", () => {
    refresh();
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(buildSnowCaps, 250);
  });
  window.addEventListener("load", refresh);
  // 書体が読み込まれてから、文字の形をなぞる
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => {
      refresh();
      buildSnowCaps();
    });
  } else {
    window.addEventListener("load", buildSnowCaps);
  }

  refresh();
  window.requestAnimationFrame(frame);
})();
