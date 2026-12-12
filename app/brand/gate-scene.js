// The gate scene's behaviour. Plain script, no build step, so the homepage can
// include it as it is and the video can load the page straight from disk.
//
// Query parameters:
//   ?frame=video                 a full-window 16:9 frame with a burned-in caption
//   ?card=title | ?card=end      with frame=video, the title or end card over the scene
//   ?play=pass,bounce,boo,freeze plays those beats once, in order, after load
//   ?embed=1                     the stage, pills and buttons only
// A page that frames the scene can also call window.LovegateScene.run("pass").
// Every line the scene says is in docs/brand.md's voice table; keep the two equal.
(() => {
  const stage = document.querySelector("[data-stage]");
  if (!stage) return;
  const $ = (s) => stage.querySelector(s);
  const gate = $("[data-gate]");
  const coin = $("[data-coin]"), boo = $("[data-boo]"), say = $("[data-say]"), cap = $("[data-cap]");
  const agent = $(".agent"), payee = $(".payee");
  const trail = document.querySelector("[data-trail]");
  const freezeButton = document.querySelector('[data-act="freeze"]');
  const params = new URLSearchParams(location.search);
  const still = matchMedia("(prefers-reduced-motion: reduce)");

  const css = getComputedStyle(document.documentElement);
  const ms = (name, fallback) => parseFloat(css.getPropertyValue(name)) || fallback;
  const SPRING = css.getPropertyValue("--lg-spring").trim() || "cubic-bezier(.34,1.56,.64,1)";
  const BEAT_2 = ms("--lg-beat-2", 320), BEAT_3 = ms("--lg-beat-3", 640);
  // The bounce's length is fixed by the kit at 480 ms, between beats 2 and 3.
  const BOUNCE = 480;

  const BUDGET = 100, PASS = 12, OVER = 400;
  let left = BUDGET, frozen = false, busy = false;

  const LINES = {
    idle: () => `Orbit has a key, a ${BUDGET} tADA budget a day and two payees.`,
    pass: () => `Paid. Orbit sent Pinch ${PASS} tADA. ${left} tADA left today.`,
    bounce: (amount) => amount === OVER
      ? `Not this one. ${OVER} tADA is over Orbit's ${BUDGET} a day, so it waits for your yes.`
      : `Not this one. ${amount} tADA is over the ${left} tADA Orbit has left today, so it waits for your yes.`,
    boo: () => "Nice try. That address isn't on Orbit's list, so the chain said no.",
    freeze: () => "Everyone's paused. No agent spends until you unfreeze.",
    thaw: () => "Back to work. Orbit can spend again, inside its budget.",
  };
  const ROWS = { pass: "", bounce: "no", boo: "no", freeze: "ice", thaw: "" };

  // log: false repeats a line without adding a trail row, since nothing new happened.
  function speak(kind, text, log = true) {
    say.textContent = text;
    if (cap) cap.textContent = text;
    stage.dataset.line = kind;
    if (!trail || !log) return;
    const row = document.createElement("li");
    row.className = ROWS[kind];
    row.innerHTML = "<i></i><span></span>";
    row.querySelector("span").textContent = text;
    trail.prepend(row);
    while (trail.children.length > 4) trail.lastChild.remove();
    if (!still.matches) row.animate([{ transform: "translateY(-10px)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: BEAT_2, easing: SPRING });
  }

  // A point on the stage, in the stage's own pixels.
  function at(el, fx, fy) {
    const s = stage.getBoundingClientRect(), r = el.getBoundingClientRect();
    return { x: r.left - s.left + r.width * fx, y: r.top - s.top + r.height * fy };
  }
  const move = (el, frames, duration, easing) => el.animate(frames, { duration, easing, fill: "forwards" }).finished;
  const place = (p, scale = 1) => `translate(${p.x}px, ${p.y}px) translate(-50%, -50%) scale(${scale})`;
  function beat(cls, duration) {
    gate.classList.add(cls);
    return new Promise((done) => setTimeout(() => { gate.classList.remove(cls); done(); }, duration));
  }

  async function pay(amount) {
    const fits = amount <= left;
    if (still.matches) {
      if (fits) { left -= amount; speak("pass", LINES.pass()); } else speak("bounce", LINES.bounce(amount));
      return;
    }
    coin.textContent = `${amount} tADA`;
    const from = at(agent, .8, .35), door = at(gate, .12, .6), exit = at(gate, .88, .6), to = at(payee, .5, .3);
    const lift = Math.min(60, stage.clientHeight * .16);
    coin.style.opacity = "1";
    try {
      if (fits) {
        await move(coin, [
          { transform: place(from, .6), opacity: 0 },
          { transform: place({ x: (from.x + door.x) / 2, y: Math.min(from.y, door.y) - lift }), opacity: 1, offset: .5 },
          { transform: place(door), opacity: 1 },
        ], BEAT_3, "ease-in-out");
        gate.classList.add("is-pass");
        // The pass itself: one 320 ms hop through the gate while the heart pulses.
        await Promise.all([
          beat("lg-pass", BEAT_2),
          move(coin, [
            { transform: place(door), opacity: 1 },
            { transform: place({ x: (door.x + exit.x) / 2, y: door.y - lift * .6 }, 1.08), opacity: 1, offset: .45 },
            { transform: place(exit), opacity: 1 },
          ], BEAT_2, SPRING),
        ]);
        await move(coin, [
          { transform: place(exit), opacity: 1 },
          { transform: place({ x: (exit.x + to.x) / 2, y: Math.min(exit.y, to.y) - lift }), opacity: 1, offset: .5 },
          { transform: place(to, .5), opacity: 0 },
        ], BEAT_3, "ease-out");
        left -= amount;
        speak("pass", LINES.pass());
        setTimeout(() => gate.classList.remove("is-pass"), BEAT_3);
      } else {
        await move(coin, [
          { transform: place(from, .6), opacity: 0 },
          { transform: place({ x: (from.x + door.x) / 2, y: Math.min(from.y, door.y) - lift }), opacity: 1, offset: .5 },
          { transform: place(door), opacity: 1 },
        ], BEAT_3, "ease-in");
        gate.classList.add("is-refused");
        speak("bounce", LINES.bounce(amount));
        // The bounce: a nudge into the gate, then a spring back 24 px.
        const back = { x: door.x - 24, y: door.y };
        await Promise.all([
          beat("lg-bounce", BOUNCE),
          move(coin, [
            { transform: place(door), opacity: 1 },
            { transform: place({ x: door.x + 8, y: door.y }), opacity: 1, offset: .3 },
            { transform: place(back), opacity: 1 },
          ], BOUNCE, SPRING),
        ]);
        await move(coin, [{ transform: place(back), opacity: 1 }, { transform: place(back), opacity: 0 }], BEAT_3, "ease-out");
        setTimeout(() => gate.classList.remove("is-refused"), BEAT_2);
      }
    } finally {
      coin.getAnimations().forEach((a) => a.cancel());
      coin.style.opacity = "0";
    }
  }

  async function stranger() {
    if (still.matches) { speak("boo", LINES.boo()); return; }
    const start = at(boo, .5, .5), door = at(gate, .1, .4);
    const dx = door.x - start.x - boo.clientWidth * .4, dy = door.y - start.y;
    const t = (x, y, r = 0) => `translate(${x}px, ${y}px) rotate(${r}deg)`;
    await move(boo, [{ transform: t(0, 0), opacity: 0 }, { transform: t(dx, dy), opacity: 1 }], BEAT_3, "ease-in");
    gate.classList.add("is-refused");
    speak("boo", LINES.boo());
    await Promise.all([
      beat("lg-bounce", BOUNCE),
      move(boo, [
        { transform: t(dx, dy), opacity: 1 },
        { transform: t(dx + 8, dy), opacity: 1, offset: .3 },
        { transform: t(dx - 24, dy, -12), opacity: 1 },
      ], BOUNCE, SPRING),
    ]);
    await move(boo, [{ transform: t(dx - 24, dy, -12), opacity: 1 }, { transform: t(dx * .4, dy * .4, -12), opacity: 0 }], BEAT_3, "ease-out");
    boo.getAnimations().forEach((a) => a.cancel());
    gate.classList.remove("is-refused");
  }

  function toggleFreeze() {
    frozen = !frozen;
    stage.classList.toggle("lg-freeze", frozen);
    if (freezeButton) freezeButton.textContent = frozen ? "Unfreeze the fleet" : "Freeze the fleet";
    speak(frozen ? "freeze" : "thaw", frozen ? LINES.freeze() : LINES.thaw());
  }

  const buttons = [...document.querySelectorAll("button[data-act]")];
  // While a beat plays the buttons say so, instead of looking ready and dropping the press.
  function setBusy(on) {
    busy = on;
    buttons.forEach((b) => { b.disabled = on; });
  }

  async function run(act) {
    if (busy) return;
    if (act === "freeze") return toggleFreeze();
    if (frozen) {
      // While frozen nothing moves; the scene says why again.
      speak("freeze", LINES.freeze(), false);
      return;
    }
    setBusy(true);
    try {
      if (act === "pass") await pay(PASS);
      else if (act === "bounce") await pay(OVER);
      else if (act === "boo") await stranger();
    } finally {
      setBusy(false);
    }
  }

  async function play(list) {
    for (const act of list) {
      await run(act);
      // The pause is reading time for the caption, so it stays when motion is off.
      await new Promise((r) => setTimeout(r, still.matches ? 2400 : 1200));
    }
  }

  document.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-act]");
    if (b) run(b.dataset.act);
  });

  if (params.get("frame") === "video") document.body.classList.add("video");
  if (params.get("embed") === "1") document.body.classList.add("embed");
  const card = params.get("card");
  if (card === "title" || card === "end") {
    document.body.classList.add("carded");
    $("[data-card]").hidden = false;
  }
  window.LovegateScene = { run, play, lines: LINES };
  const queued = (params.get("play") || "").split(",").map((s) => s.trim()).filter(Boolean);
  if (queued.length) {
    // Fonts settle first so the coin's path is measured on the final layout.
    document.fonts.ready.then(() => setTimeout(() => play(queued), 600));
  }
})();
