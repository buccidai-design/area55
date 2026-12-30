/* エリア55 レジ／QR注文の共通処理。既存の lunchDays は読むだけ。 */
(function (global) {
  const DEMO = new URLSearchParams(location.search).get("demo") === "1";
  const STAFF_PIN = "5555";
  const TAX_RATE = 0.10;
  const SEATS = [
    { id: "T1", label: "テーブル1", short: "T1", max: 5 },
    { id: "T2", label: "テーブル2", short: "T2", max: 5 },
    { id: "T3", label: "テーブル3", short: "T3", max: 6 },
    { id: "BOX", label: "ボックス席", short: "BOX", max: 7 },
    { id: "C1", label: "カウンター1", short: "C1", max: 2 },
    { id: "C2", label: "カウンター2", short: "C2", max: 2 },
    { id: "C3", label: "カウンター3", short: "C3", max: 2 },
    { id: "C4", label: "カウンター4", short: "C4", max: 2 },
    { id: "C5", label: "カウンター5", short: "C5", max: 2 },
    { id: "C6", label: "カウンター6", short: "C6", max: 2 }
  ];
  const PAYS = ["現金", "PayPay", "d払い", "クレジット", "その他"];
  const FIREBASE = {
    apiKey: "AIzaSyCYE-SAC636QFI5nNiS0YYuvkGpxb1Jebk",
    authDomain: "area55-points.firebaseapp.com",
    projectId: "area55-points",
    storageBucket: "area55-points.firebasestorage.app",
    messagingSenderId: "1095859185089",
    appId: "1:1095859185089:web:5fe03a11d4a170aca83b40"
  };
  const DEMO_KEY = "area55-pos-demo-v1";

  function jstToday(d) {
    return (d || new Date()).toLocaleDateString("sv-SE", { timeZone: "Asia/Tokyo" });
  }
  function yen(n) {
    return Number(n || 0).toLocaleString("ja-JP");
  }
  function uid(prefix) {
    return (prefix || "id") + "-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
  }
  function token() {
    const a = new Uint8Array(16);
    (crypto.getRandomValues ? crypto.getRandomValues(a) : a.forEach((_, i) => { a[i] = Math.floor(Math.random() * 256); }));
    return Array.from(a, b => b.toString(16).padStart(2, "0")).join("");
  }
  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function seatById(id) {
    const seat = SEATS.find(s => s.id === id);
    if (seat) return seat;
    if (String(id || "").indexOf("TO") === 0) return { id: id, label: id.replace("TO", "テイクアウト"), short: id, max: 20, takeout: true };
    return null;
  }
  function isTakeoutId(id) { return String(id || "").indexOf("TO") === 0; }
  function hostSeat(dayDoc, id) {
    if (dayDoc && dayDoc.linkT12 && (id === "T1" || id === "T2")) return "T1";
    return id;
  }
  function isAlcoholItem(item) {
    if (!item) return false;
    if (item.categoryId === "c17" || item.name === "ソフトドリンク" || item.name === "ウーロン茶" || item.name === "アサヒドライゼロ(ノンアルコールビール)") return false;
    if (item.top === "drink") return true;
    if (item.channel === "lunch" && ["スーパードライ","ハートランド","ニッカハイボール","カナディアンクラブ","グランダッド"].indexOf(item.name) >= 0) return true;
    if (item.top === "happy") return true;
    if (item.top === "course") return true;
    return false;
  }
  function taxRateFor(item, takeout) {
    if (!takeout) return 0.10;
    return isAlcoholItem(item) ? 0.10 : 0.08;
  }

  function emptyDay(day) {
    return {
      day: day,
      visits: {},
      bills: {},
      queue: [],
      calls: [],
      checkouts: [],
      cashMoves: [],
      openingCash: 0,
      close: null,
      receiptSeq: 1,
      takeoutSeq: 1,
      linkT12: false,
      updatedAt: Date.now()
    };
  }

  const TOPS = [
    { id: "food", name: "フード" },
    { id: "drink", name: "ドリンク" },
    { id: "course", name: "コース" },
    { id: "happy", name: "ハッピーアワー" }
  ];
  const TOP_BY_CAT = {
    c01: "course", c02: "course",
    c03: "food", c04: "food", c05: "food", c06: "food", c07: "food", c08: "food", c09: "food", c10: "food",
    c11: "drink", c12: "drink", c13: "drink", c14: "drink", c15: "drink", c16: "drink", c17: "drink",
    c18: "happy",
    c19: "lunch", c20: "lunch", c21: "lunch"
  };

  function defaultMenu() {
    return ensureMenuNav(clone(global.POS_MENU_DEFAULT || { categories: [], items: [], conflicts: [] }));
  }

  function ensureMenuNav(menu) {
    menu = menu || { categories: [], items: [], conflicts: [] };
    (menu.categories || []).forEach(c => {
      if (!c.top) c.top = TOP_BY_CAT[c.id] || (c.id && String(c.id).indexOf("lunch") >= 0 ? "lunch" : "food");
    });
    (menu.items || []).forEach(it => {
      const cat = (menu.categories || []).find(c => c.id === it.categoryId);
      if (!it.top) it.top = (cat && cat.top) || TOP_BY_CAT[it.categoryId] || (it.channel === "lunch" ? "lunch" : "food");
    });
    return menu;
  }

  function subsFor(menu, top, channel) {
    return (menu.categories || []).filter(c => !c.hidden && c.top === top && (menu.items || []).some(it => !it.hidden && it.categoryId === c.id && (!channel || (channel === "night" ? it.channel !== "lunch" : it.channel === channel))));
  }

  function lineAmount(line) {
    if (!line || line.cancelled) return 0;
    return Math.round((line.unitPrice || 0) * (line.qty || 0));
  }
  function lineTax(line) {
    const amt = lineAmount(line);
    const rate = typeof line.taxRate === "number" ? line.taxRate : TAX_RATE;
    if (line.taxMode === "excluded") return Math.round(amt * rate);
    return amt - Math.round(amt / (1 + rate));
  }
  function billSubtotal(bill) {
    return (bill.lines || []).reduce((s, ln) => s + lineAmount(ln), 0);
  }
  function billTax(bill) {
    return (bill.lines || []).reduce((s, ln) => s + lineTax(ln), 0);
  }
  function discountValue(bill) {
    const sub = billSubtotal(bill);
    const d = bill.discount || { type: "none", value: 0 };
    if (d.type === "amount") return Math.min(sub, Math.max(0, Math.round(d.value || 0)));
    if (d.type === "percent") return Math.min(sub, Math.round(sub * Math.max(0, d.value || 0) / 100));
    return 0;
  }
  function billTotal(bill) {
    const lines = bill.lines || [];
    const excludedTax = lines.reduce((s, ln) => s + (ln.taxMode === "excluded" ? lineTax(ln) : 0), 0);
    return Math.max(0, billSubtotal(bill) + excludedTax - discountValue(bill));
  }
  function unpaidLines(bill) {
    return (bill.lines || []).filter(ln => !ln.cancelled && !ln.paidCheckoutId);
  }

  function demoLoad() {
    try { return JSON.parse(localStorage.getItem(DEMO_KEY) || "null"); } catch (e) { return null; }
  }
  function demoSave(state) {
    localStorage.setItem(DEMO_KEY, JSON.stringify(state));
    try { localStorage.setItem(DEMO_KEY + "-ping", String(Date.now())); } catch (e) {}
  }

  function seedDemo() {
    const day = jstToday();
    const existing = demoLoad();
    if (existing && existing.day && existing.day.day === day && existing.seeded) return existing;
    const menu = defaultMenu();
    const state = {
      seeded: true,
      day: emptyDay(day),
      menu: menu,
      qr: {},
      inbox: [],
      lunch: {
        day: day,
        orders: [
          { id: "demo-lunch-1", seq: 1, seat: "T1", seatLabel: "テーブル1", people: 2, partySize: 2, paid: true, pay: "現金", total: 1500, time: "12:05", seatedAt: Date.now() - 3 * 3600000, items: [{ name: "カレー", price: 700, qty: 1, amount: 700 }, { name: "唐揚げ", price: 800, qty: 1, amount: 800 }] },
          { id: "demo-lunch-2", seq: 2, seat: "C2", seatLabel: "カウンター2", people: 1, partySize: 1, paid: true, pay: "PayPay", total: 900, time: "12:20", seatedAt: Date.now() - 2.5 * 3600000, items: [{ name: "広島風つけ麺", price: 900, qty: 1, amount: 900 }] },
          { id: "demo-lunch-3", seq: 3, seat: "T3", seatLabel: "テーブル3", people: 3, partySize: 3, paid: true, pay: "d払い", total: 2400, time: "12:40", seatedAt: Date.now() - 2 * 3600000, items: [{ name: "しょうが焼き", price: 800, qty: 3, amount: 2400 }] },
          { id: "demo-lunch-4", seq: 4, seat: "BOX", seatLabel: "ボックス席", people: 2, partySize: 2, paid: false, pay: null, total: 800, time: "13:10", items: [{ name: "辛みそ", price: 800, qty: 1, amount: 800 }] }
        ]
      }
    };
    // 架空の夜会計（履歴・レジ締め確認用）
    state.day.openingCash = 20000;
    state.day.checkouts.push({
      id: "demo-co-1",
      receiptNo: 1,
      at: Date.now() - 50 * 60000,
      seat: "C1",
      seatLabel: "カウンター1",
      people: 1,
      lines: [{ id: "dl1", name: "アサヒスーパードライ", qty: 1, unitPrice: 770, taxMode: "included", taxRate: 0.1 }],
      subtotal: 770,
      discount: 0,
      tax: 70,
      total: 770,
      pays: [{ method: "現金", amount: 770 }],
      tendered: 1000,
      change: 230,
      voided: false,
      source: "pos"
    });
    state.day.receiptSeq = 2;
    // T1 を来店中にして QR デモがすぐ試せるようにする
    const visitId = "demo-visit-t1";
    const tok = "demotoken-t1-area55";
    state.day.visits.T1 = { visitId: visitId, token: tok, people: 2, openedAt: Date.now() - 20 * 60000, status: "open" };
    state.day.bills.T1 = { visitId: visitId, seat: "T1", people: 2, lines: [], discount: { type: "none", value: 0 } };
    state.qr.T1 = { open: true, token: tok, visitId: visitId, seat: "T1", seatLabel: "テーブル1", people: 2, lines: [], pending: [], total: 0, updatedAt: Date.now() };
    demoSave(state);
    return state;
  }

  let db = null;
  let ready = Promise.resolve();

  function initFirebase() {
    if (DEMO) return Promise.resolve(null);
    if (db) return Promise.resolve(db);
    ready = new Promise((resolve, reject) => {
      if (!global.firebase) { reject(new Error("Firebaseを読み込めません")); return; }
      if (!firebase.apps.length) firebase.initializeApp(FIREBASE);
      db = firebase.firestore();
      resolve(db);
    });
    return ready;
  }

  async function readLunchDay(day) {
    if (DEMO) {
      const st = seedDemo();
      return st.lunch && st.lunch.day === day ? st.lunch : { day: day, orders: [] };
    }
    await initFirebase();
    const snap = await db.collection("lunchDays").doc(day).get();
    if (!snap.exists) return { day: day, orders: [] };
    const data = snap.data() || {};
    return { day: day, orders: data.orders || [], seq: data.seq || 0 };
  }

  function lunchSalesRows(lunch) {
    const rows = [];
    (lunch.orders || []).forEach(o => {
      if (!o.paid) return;
      const at = typeof o.seatedAt === "number" ? o.seatedAt : Date.parse((lunch.day || jstToday()) + "T" + (o.time || "12:00") + ":00+09:00");
      (o.items || []).forEach(it => {
        const qty = it.qty || 0;
        const amount = typeof it.amount === "number" ? it.amount : (it.price || 0) * qty;
        rows.push({
          source: "lunch",
          channel: "ランチ",
          at: at,
          seat: o.seat,
          people: o.partySize || o.people || 0,
          pay: o.pay || "",
          name: it.name,
          qty: qty,
          amount: amount,
          orderId: o.id,
          checkoutId: "lunch:" + o.id
        });
      });
    });
    return rows;
  }

  function posSalesRows(dayDoc) {
    const rows = [];
    (dayDoc.checkouts || []).forEach(c => {
      if (c.voided) return;
      (c.lines || []).forEach(ln => {
        if (ln.cancelled) return;
        rows.push({
          source: "pos",
          channel: c.takeout ? "テイクアウト" : "夜",
          at: c.at,
          seat: c.seat,
          people: c.people || 0,
          pay: (c.pays && c.pays[0] && c.pays[0].method) || "",
          pays: c.pays || [],
          name: ln.name,
          qty: ln.qty || 0,
          amount: lineAmount(ln),
          checkoutId: c.id,
          total: c.total
        });
      });
    });
    return rows;
  }

  async function loadMenu() {
    if (DEMO) return ensureMenuNav(seedDemo().menu || defaultMenu());
    await initFirebase();
    const snap = await db.collection("posConfig").doc("menu").get();
    if (!snap.exists) return defaultMenu();
    const data = snap.data() || {};
    if (!data.items || !data.items.length) return defaultMenu();
    return ensureMenuNav(data);
  }

  async function saveMenu(menu) {
    if (DEMO) {
      const st = seedDemo();
      st.menu = menu;
      demoSave(st);
      return;
    }
    await initFirebase();
    await db.collection("posConfig").doc("menu").set({
      categories: menu.categories || [],
      items: menu.items || [],
      conflicts: menu.conflicts || [],
      updatedAt: Date.now()
    });
  }

  async function loadDay(day) {
    if (DEMO) {
      const st = seedDemo();
      if (!st.day || st.day.day !== day) {
        st.day = emptyDay(day);
        demoSave(st);
      }
      return Object.assign(emptyDay(day), clone(st.day));
    }
    await initFirebase();
    const snap = await db.collection("posDays").doc(day).get();
    return snap.exists ? Object.assign(emptyDay(day), snap.data()) : emptyDay(day);
  }

  async function saveDay(dayDoc) {
    dayDoc.updatedAt = Date.now();
    if (DEMO) {
      const st = seedDemo();
      st.day = dayDoc;
      demoSave(st);
      return;
    }
    await initFirebase();
    await db.collection("posDays").doc(dayDoc.day).set(dayDoc);
  }

  async function publishQr(seatId, pub) {
    if (DEMO) {
      const st = seedDemo();
      st.qr = st.qr || {};
      if (!pub) delete st.qr[seatId];
      else st.qr[seatId] = pub;
      demoSave(st);
      return;
    }
    await initFirebase();
    const ref = db.collection("posQrPublic").doc(seatId);
    if (!pub) await ref.set({ open: false, token: "", visitId: "", seat: seatId, lines: [], pending: [], total: 0, updatedAt: Date.now() });
    else await ref.set(pub);
  }

  async function readQr(seatId) {
    if (DEMO) {
      const st = seedDemo();
      return (st.qr && st.qr[seatId]) || { open: false, seat: seatId };
    }
    await initFirebase();
    const snap = await db.collection("posQrPublic").doc(seatId).get();
    return snap.exists ? snap.data() : { open: false, seat: seatId };
  }

  function publicFromBill(dayDoc, seatId) {
    const visit = (dayDoc.visits || {})[seatId];
    const host = hostSeat(dayDoc, seatId);
    const bill = (dayDoc.bills || {})[host];
    const seat = seatById(seatId);
    if (!visit || visit.status !== "open") {
      return { open: false, token: "", visitId: "", seat: seatId, seatLabel: seat ? seat.label : seatId, lines: [], pending: [], total: 0, updatedAt: Date.now() };
    }
    const linked = dayDoc.linkT12 && (seatId === "T1" || seatId === "T2");
    const lines = unpaidLines(bill || { lines: [] }).map(ln => ({ name: ln.name, qty: ln.qty, unitPrice: ln.unitPrice, amount: lineAmount(ln) }));
    const pending = (dayDoc.queue || []).filter(q => {
      if (q.status !== "pending") return false;
      if (linked) return q.seat === "T1" || q.seat === "T2";
      return q.seat === seatId && q.visitId === visit.visitId;
    }).map(q => ({ id: q.id, items: (q.items || []).map(it => ({ name: it.name, qty: it.qty })), status: q.status, createdAt: q.createdAt }));
    const people = linked
      ? (((dayDoc.visits.T1 && dayDoc.visits.T1.people) || 0) + ((dayDoc.visits.T2 && dayDoc.visits.T2.people) || 0))
      : (visit.people || 1);
    return {
      open: true,
      token: visit.token,
      visitId: visit.visitId,
      seat: seatId,
      seatLabel: linked ? "テーブル1＋テーブル2" : (seat ? seat.label : seatId),
      people: people,
      lines: lines,
      pending: pending,
      total: bill ? billTotal(Object.assign({}, bill, { lines: unpaidLines(bill) })) : 0,
      updatedAt: Date.now()
    };
  }

  async function syncPublicSeats(dayDoc) {
    for (const s of SEATS) await publishQr(s.id, publicFromBill(dayDoc, s.id));
  }

  async function submitQrOrder(seatId, tok, items) {
    const pub = await readQr(seatId);
    if (!pub.open || !pub.token || pub.token !== tok) throw new Error("このお席ではいま注文できません。スタッフをお呼びください。");
    const clean = (items || []).map(it => ({
      itemId: String(it.itemId || ""),
      name: String(it.name || "").slice(0, 80),
      qty: Math.max(1, Math.min(20, Number(it.qty) || 1)),
      unitPrice: Math.max(0, Math.round(Number(it.unitPrice) || 0))
    })).filter(it => it.name && it.qty);
    if (!clean.length) throw new Error("商品を選んでください。");
    const rec = {
      id: uid("qr"),
      seat: seatId,
      visitId: pub.visitId,
      token: tok,
      items: clean,
      status: "pending",
      source: "qr",
      createdAt: Date.now()
    };
    if (DEMO) {
      const st = seedDemo();
      st.inbox = st.inbox || [];
      st.inbox.push(rec);
      const day = st.day;
      day.queue = day.queue || [];
      day.queue.push(rec);
      const qr = st.qr[seatId] || publicFromBill(day, seatId);
      qr.pending = (qr.pending || []).concat([{ id: rec.id, items: clean.map(it => ({ name: it.name, qty: it.qty })), status: "pending", createdAt: rec.createdAt }]);
      st.qr[seatId] = qr;
      demoSave(st);
      return rec;
    }
    await initFirebase();
    await db.collection("posQrInbox").doc(jstToday()).collection("items").doc(rec.id).set(rec);
    return rec;
  }

  async function callStaff(seatId, tok) {
    const pub = await readQr(seatId);
    if (!pub.open || pub.token !== tok) throw new Error("このお席では呼び出せません。");
    const rec = { id: uid("call"), seat: seatId, visitId: pub.visitId, token: tok, status: "open", createdAt: Date.now() };
    if (DEMO) {
      const st = seedDemo();
      st.day.calls = st.day.calls || [];
      st.day.calls.push(rec);
      demoSave(st);
      return rec;
    }
    await initFirebase();
    await db.collection("posQrCalls").doc(rec.id).set(rec);
    return rec;
  }

  async function pullInbox(day) {
    if (DEMO) {
      const st = seedDemo();
      return (st.inbox || []).filter(x => x.status === "pending");
    }
    await initFirebase();
    const qs = await db.collection("posQrInbox").doc(day).collection("items").where("status", "==", "pending").get();
    const out = [];
    qs.forEach(d => out.push(d.data()));
    return out;
  }

  async function markInbox(day, id, status) {
    if (DEMO) {
      const st = seedDemo();
      (st.inbox || []).forEach(x => { if (x.id === id) x.status = status; });
      demoSave(st);
      return;
    }
    await initFirebase();
    await db.collection("posQrInbox").doc(day).collection("items").doc(id).set({ status: status, updatedAt: Date.now() }, { merge: true });
  }

  async function pullCalls() {
    if (DEMO) {
      const st = seedDemo();
      return (st.day.calls || []).filter(c => c.status === "open");
    }
    await initFirebase();
    const qs = await db.collection("posQrCalls").where("status", "==", "open").get();
    const out = [];
    qs.forEach(d => out.push(d.data()));
    return out;
  }

  async function closeCall(id) {
    if (DEMO) {
      const st = seedDemo();
      (st.day.calls || []).forEach(c => { if (c.id === id) c.status = "done"; });
      demoSave(st);
      return;
    }
    await initFirebase();
    await db.collection("posQrCalls").doc(id).set({ status: "done", updatedAt: Date.now() }, { merge: true });
  }

  function listen(cb) {
    if (DEMO) {
      const fire = () => cb();
      window.addEventListener("storage", fire);
      const t = setInterval(fire, 1200);
      return () => { window.removeEventListener("storage", fire); clearInterval(t); };
    }
    let unsubs = [];
    initFirebase().then(() => {
      const day = jstToday();
      unsubs.push(db.collection("posDays").doc(day).onSnapshot(() => cb()));
      unsubs.push(db.collection("posQrInbox").doc(day).collection("items").onSnapshot(() => cb()));
      unsubs.push(db.collection("posQrCalls").onSnapshot(() => cb()));
      unsubs.push(db.collection("lunchDays").doc(day).onSnapshot(() => cb()));
    }).catch(() => {});
    return () => unsubs.forEach(u => { try { u(); } catch (e) {} });
  }

  function expectedCash(dayDoc) {
    let cash = Number(dayDoc.openingCash || 0);
    (dayDoc.checkouts || []).forEach(c => {
      if (c.voided) return;
      (c.pays || []).forEach(p => { if (p.method === "現金") cash += Number(p.amount || 0); });
    });
    (dayDoc.cashMoves || []).forEach(m => {
      if (m.type === "in") cash += Number(m.amount || 0);
      if (m.type === "out") cash -= Number(m.amount || 0);
    });
    return cash;
  }

  function csvEscape(v) {
    const s = String(v == null ? "" : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  function downloadCsv(filename, rows) {
    const text = rows.map(r => r.map(csvEscape).join(",")).join("\n");
    const blob = new Blob(["\ufeff" + text], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  global.POS = {
    DEMO, STAFF_PIN, TAX_RATE, SEATS, PAYS, FIREBASE, TOPS,
    jstToday, yen, uid, token, clone, seatById, isTakeoutId, hostSeat, isAlcoholItem, taxRateFor, emptyDay, defaultMenu,
    lineAmount, lineTax, billSubtotal, billTax, discountValue, billTotal, unpaidLines, ensureMenuNav, subsFor,
    seedDemo, initFirebase, readLunchDay, lunchSalesRows, posSalesRows,
    loadMenu, saveMenu, loadDay, saveDay, publishQr, readQr, publicFromBill, syncPublicSeats,
    submitQrOrder, callStaff, pullInbox, markInbox, pullCalls, closeCall, listen,
    expectedCash, downloadCsv
  };
})(window);
