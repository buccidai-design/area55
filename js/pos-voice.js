/* レジの音声通知。同梱WAVを使うので、端末に日本語音声がなくても鳴る。 */
(function (global) {
  const KEY = "area55-pos-voice";
  const SEEN = "area55-pos-announced";
  let unlocked = false;
  let enabled = localStorage.getItem(KEY) !== "off";
  let primed = false;
  let speaking = false;
  let queue = [];
  const chime = new Audio("audio/chime.wav");
  const orderVoice = new Audio("audio/order-ja.wav");
  const callVoice = new Audio("audio/call-ja.wav");
  [chime, orderVoice, callVoice].forEach(a => { a.preload = "auto"; });

  function seen() {
    try { return JSON.parse(localStorage.getItem(SEEN) || "{}") || {}; } catch (e) { return {}; }
  }
  function saveSeen(map) {
    const keys = Object.keys(map);
    if (keys.length > 400) keys.slice(0, keys.length - 300).forEach(k => delete map[k]);
    localStorage.setItem(SEEN, JSON.stringify(map));
  }
  function mark(ids) {
    const map = seen();
    ids.forEach(id => { map[id] = 1; });
    saveSeen(map);
  }

  async function unlock() {
    unlocked = true;
    try {
      chime.muted = true;
      await chime.play();
      chime.pause();
      chime.currentTime = 0;
      chime.muted = false;
    } catch (e) {}
    pump();
  }

  function play(audio) {
    return new Promise(resolve => {
      const done = () => { audio.onended = null; audio.onerror = null; resolve(); };
      audio.onended = done;
      audio.onerror = done;
      const p = audio.play();
      if (p && p.catch) p.catch(done);
    });
  }

  async function pump() {
    if (speaking || !unlocked || !enabled || !queue.length) return;
    speaking = true;
    const kind = queue.shift();
    try {
      chime.currentTime = 0;
      await play(chime);
      const voice = kind === "call" ? callVoice : orderVoice;
      voice.currentTime = 0;
      await play(voice);
    } catch (e) {}
    speaking = false;
    pump();
  }

  function enqueue(kind) {
    if (!enabled) return;
    if (queue.indexOf(kind) < 0 && !(speaking && queue.length === 0 && kind === "order")) {
      // 同じ種類が待ち行列にあれば重ねない。再生中でも次の1回だけ残す。
      if (!queue.includes(kind)) queue.push(kind);
    }
    pump();
  }

  function observe(day, calls) {
    const pending = (day.queue || []).filter(q => q.status === "pending" && q.source === "qr").map(q => "o:" + q.id);
    const openCalls = (calls || day.calls || []).filter(c => c.status === "open").map(c => "c:" + c.id);
    const ids = pending.concat(openCalls);
    if (!primed) {
      mark(ids);
      primed = true;
      return;
    }
    const map = seen();
    let newOrder = false, newCall = false;
    ids.forEach(id => {
      if (map[id]) return;
      map[id] = 1;
      if (id.indexOf("o:") === 0) newOrder = true;
      if (id.indexOf("c:") === 0) newCall = true;
    });
    saveSeen(map);
    if (newOrder) enqueue("order");
    if (newCall) enqueue("call");
  }

  function setEnabled(on) {
    enabled = !!on;
    localStorage.setItem(KEY, enabled ? "on" : "off");
    if (!enabled) queue = [];
  }

  async function test() {
    if (!unlocked) await unlock();
    enqueue("order");
  }

  global.POSVoice = { unlock, observe, setEnabled, test, isEnabled: () => enabled, isUnlocked: () => unlocked };
})(window);
