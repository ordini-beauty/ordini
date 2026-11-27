import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, sendPasswordResetEmail }
  from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, collection, doc, onSnapshot,
  addDoc, setDoc, deleteDoc, writeBatch, serverTimestamp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { giacenzaOmaggi, daRicontattare, linkWhatsApp, euro, chiave, IO, STORICO, completaCostiScorta } from "./calc.js?v=55";
import { convertiFoglio, parseOmaggi, dividiProdotti, abbinaSigla } from "./importa.js?v=55";
import { qtaDi, isMia, totaleAcquisto, indiceProdotti, costoRiga, calcolaVendita, magazzino, valoreMagazzino, valoreInArrivo, valoreTolti, costiDaTotale, stimaDaSconto, scontoDi, valoreOrdine, fatturaInAttesa,
  riepilogo, mesiPresenti, venditeComeOrdini, acquistiComeOrdini, convertiOrdini } from "./model.js?v=55";

// ---------- Configurazione ----------
// Il file viene letto come testo: funziona con o senza "export", con le righe import di Firebase e con i commenti.
async function leggiConfig() {
  const r = await fetch("firebase-config.js", { cache: "no-store" });
  if (!r.ok) throw new Error(`firebase-config.js non trovato (errore ${r.status}). Deve stare nella stessa cartella di index.html.`);
  const testo = (await r.text()).replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const cfg = {};
  for (const m of testo.matchAll(/["']?(apiKey|authDomain|projectId|storageBucket|messagingSenderId|appId|measurementId)["']?\s*:\s*["'`]([^"'`]+)["'`]/g)) cfg[m[1]] = m[2].trim();
  if (!cfg.apiKey || !cfg.projectId || !cfg.appId) throw new Error("In firebase-config.js non trovo apiKey, projectId e appId. Incolla il blocco di configurazione copiato dalla console Firebase.");
  if (/INSERISCI/.test(JSON.stringify(cfg))) throw new Error("firebase-config.js contiene ancora i valori di esempio “INSERISCI…”: incolla la configurazione del tuo progetto Firebase.");
  return cfg;
}
const firebaseConfig = await leggiConfig();
window.__appAvviata = true;

const fb = initializeApp(firebaseConfig);
const auth = getAuth(fb);
// Cache locale: funziona anche offline e sincronizza quando torna la rete
const db = initializeFirestore(fb, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });

// ---------- Stato ----------
let uid = null;
let clienti = [], acquisti = [], vendite = [], catalogo = [], movimenti = [], ordiniVecchi = [];
let impostazioni = { giorniRicontatto: 60, ultimoBackup: null };
let caricati = new Set();
let unsub = [];
let vista = "home";
let meseSel = oggi().slice(0, 7);
let cercaClienti = "";
let vistaAcquisti = "ordini";     // ordini | magazzino | omaggi
let vistaOmaggi = "ordini";
let filtroVendite = "tutte";
let selezione = null;            // { tipo: "acquisti" | "vendite", ids: Set } — scelta di più ordini da eliminare

// ---------- Utilità ----------
const col = (nome) => collection(db, "utenti", uid, nome);
const docImpostazioni = () => doc(db, "utenti", uid, "impostazioni", "generale");
const $ = (s, root = document) => root.querySelector(s);
const $$ = (s, root = document) => [...root.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const numIt = (v) => { const n = Number(String(v ?? "").replace(/\s|€/g, "").replace(",", ".")); return isNaN(n) ? 0 : n; };
const inIt = (v) => v === null || v === undefined || v === "" ? "" : (typeof v === "number" ? (Math.round(v * 100) / 100).toFixed(2) : String(v)).replace(".", ",");
const nuovoId = () => Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
function oggi() { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
const dataIt = (iso) => iso ? new Date(iso + "T00:00").toLocaleDateString("it-IT") : "";
const dataLunga = (iso) => iso ? new Date(iso + "T00:00").toLocaleDateString("it-IT", { day: "numeric", month: "long" }) : "";
const giorniDa = (iso) => iso ? Math.round((Date.parse(oggi() + "T00:00Z") - Date.parse(iso + "T00:00Z")) / 86400000) : 0;
const slug = (s) => chiave(s).replace(/[^a-z0-9àèéìòù]+/g, "-").replace(/^-|-$/g, "").slice(0, 120) || nuovoId();
const somma = (arr, f) => arr.reduce((s, x) => s + (Number(f(x)) || 0), 0);
const plurale = (n, uno, tanti) => `${n} ${n === 1 ? uno : tanti}`;
const pulisci = (o) => JSON.parse(JSON.stringify(o, (k, v) => (k.startsWith("_") ? undefined : v)));   // niente campi interni/undefined

const nomeClienteId = (id, v) => id === IO ? "Per me" : id === STORICO ? (v?.clientiStorico || "Più clienti") : (clienti.find(c => c.id === id)?.nome || "Cliente eliminata");
const nomeVendita = (v) => nomeClienteId(v.clienteId, v);
const primoNome = (c) => String(c?.nome || "").split(" ")[0];
const nomeArt = (r) => `${qtaDi(r) > 1 ? qtaDi(r) + "× " : ""}${r.nome}`;
const elencoRighe = (righe) => righe.map(nomeArt).join(", ");
const acquistoDi = (id) => acquisti.find(a => a.id === id);
const MESI = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"];
const compleannoTesto = (mmdd) => { if (!mmdd) return ""; const [m, d] = mmdd.split("-").map(Number); return `${d} ${MESI[m - 1]}`; };
function prossimoCompleanno(mmdd) {
  if (!/^\d{2}-\d{2}$/.test(mmdd || "")) return null;
  const oggiIso = oggi(), anno = Number(oggiIso.slice(0, 4));
  let data = `${anno}-${mmdd}`;
  if (data < oggiIso) data = `${anno + 1}-${mmdd}`;
  return { data, giorni: Math.round((Date.parse(data + "T00:00Z") - Date.parse(oggiIso + "T00:00Z")) / 86400000) };
}
// una riga è "da ordinare" se non è collegata a un acquisto e non ha un costo noto
const rigaDaOrdinare = (r) => !r.fonte && (r.costo === undefined || r.costo === null);
const consegnabile = (r) => !r.consegnato && !rigaDaOrdinare(r) && (!r.fonte || acquistoDi(r.fonte.acquistoId)?.arrivato !== false);
const rigaArrivata = (r) => !r.fonte ? !rigaDaOrdinare(r) : acquistoDi(r.fonte.acquistoId)?.arrivato !== false;

// Colore fisso per ogni persona (avatar)
const PALETTE = ["c-pink", "c-orange", "c-purple", "c-blue", "c-green", "c-gold"];
const coloreDi = (nome) => PALETTE[[...chiave(nome)].reduce((s, ch) => s + ch.charCodeAt(0), 0) % PALETTE.length];
const iniziali = (nome) => String(nome || "?").split(/\s+/).filter(Boolean).slice(0, 2).map(p => p[0].toUpperCase()).join("") || "?";
const avatar = (nome, isIo) => `<div class="avatar ${isIo ? "c-pink" : coloreDi(nome)}">${isIo ? "Io" : esc(iniziali(nome))}</div>`;
const avatarVendita = (v) => avatar(nomeVendita(v), isMia(v));

// ---------- Avvisi (con Annulla) ----------
let toastTimer;
function avviso(testo, annulla) {
  const t = $("#toast");
  // la scheda aperta (dialog) sta sopra a tutto: l'avviso va messo dentro di lei, altrimenti resta nascosto dietro
  const sheet = $("#sheet"), dove = sheet.open ? sheet : document.body;
  if (t.parentElement !== dove) dove.appendChild(t);
  t.innerHTML = `<span>${esc(testo)}</span>${annulla ? `<button id="toast-undo">Annulla</button>` : ""}`;
  t.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), annulla ? 6000 : 2500);
  $("#toast-undo")?.addEventListener("click", async () => { t.classList.add("hidden"); await annulla(); avviso("Annullato"); });
}

// ---------- Accesso ----------
onAuthStateChanged(auth, (user) => {
  document.getElementById("diagnosi")?.classList.add("hidden");   // se l'avviso era comparso per lentezza, lo tolgo
  unsub.forEach(u => u()); unsub = []; caricati = new Set();
  if (!user) { uid = null; $("#app").classList.add("hidden"); $("#login").classList.remove("hidden"); return; }
  uid = user.uid;
  $("#login").classList.add("hidden"); $("#app").classList.remove("hidden");
  // se Firebase rifiuta la lettura lo dico, invece di mostrare l'app vuota come se i dati non ci fossero
  const erroreLettura = (nome) => (err) => { console.error(nome, err); avviso(`Non riesco a leggere i dati (${nome}): ${err?.code === "permission-denied" ? "accesso negato, esci e rientra" : (err?.message || err)}. I dati non sono cancellati.`); };
  const ascolta = (nome, cb) => unsub.push(onSnapshot(col(nome), s => {
    try { cb(s.docs.map(d => ({ id: d.id, ...d.data() }))); } catch (e) { console.error(nome, e); }
    caricati.add(nome); render(); }, erroreLettura(nome)));
  const perData = (a, b) => String(b.data || "").localeCompare(String(a.data || ""));
  ascolta("clienti", d => clienti = d.sort((a, b) => String(a.nome || "").localeCompare(String(b.nome || ""), "it")));
  ascolta("acquisti", d => acquisti = d.sort(perData));
  ascolta("vendite", d => vendite = d.sort(perData));
  ascolta("ordini", d => ordiniVecchi = d);
  ascolta("catalogo", d => catalogo = d);
  ascolta("movimentiOmaggi", d => movimenti = d);
  unsub.push(onSnapshot(docImpostazioni(), s => { impostazioni = { giorniRicontatto: 60, ultimoBackup: null, ...(s.data() || {}) }; caricati.add("impostazioni"); render(); }));
});

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  try { await signInWithEmailAndPassword(auth, $("#login-email").value, $("#login-pass").value); $("#login-error").textContent = ""; }
  catch { $("#login-error").textContent = "Email o password non corrette."; }
});
$("#btn-register").addEventListener("click", async () => {
  if (!$("#login-email").value || !$("#login-pass").value) { $("#login-error").textContent = "Scrivi email e password, poi tocca di nuovo qui."; return; }
  try { await createUserWithEmailAndPassword(auth, $("#login-email").value, $("#login-pass").value); }
  catch (err) { $("#login-error").textContent = err.code === "auth/weak-password" ? "La password deve avere almeno 6 caratteri." :
    err.code === "auth/email-already-in-use" ? "Questa email ha già un account: tocca Entra." : "Impossibile creare l'account."; }
});
$("#btn-reset").addEventListener("click", async () => {
  const email = $("#login-email").value.trim();
  if (!email) { $("#login-error").textContent = "Scrivi prima la tua email."; return; }
  try { await sendPasswordResetEmail(auth, email); $("#login-error").textContent = "Ti ho mandato un'email per cambiare la password."; }
  catch { $("#login-error").textContent = "Impossibile inviare l'email."; }
});

// ---------- Navigazione ----------
const VISTE = {
  home:     { titolo: "Oggi", fab: ["Nuovo", () => sceltaNuovo()] },
  acquisti: { titolo: "Acquisti", fab: ["Ordine a Yves Rocher", () => vistaAcquisti === "omaggi" ? apriNuovoOmaggio() : vistaAcquisti === "codici" ? sceltaNuovoCodice() : apriAcquisto()] },
  vendite:  { titolo: "Vendite", fab: ["Ordine di una cliente", () => apriVendita()] },
  clienti:  { titolo: "Clienti", fab: ["Nuova cliente", () => apriCliente()] },
  soldi:    { titolo: "Riepilogo", fab: null }
};
$$(".tabbar button").forEach(b => b.addEventListener("click", () => vai(b.dataset.view)));
$("#fab").addEventListener("click", () => VISTE[vista].fab?.[1]());

function vai(v) {
  vista = v; selezione = null;
  $$(".tabbar button").forEach(x => x.classList.toggle("active", x.dataset.view === v));
  window.scrollTo(0, 0);
  render();
}

function render() {
  if (!uid) return;
  programmaNotificheTraPoco();
  const v = VISTE[vista];
  $("#view-title").textContent = v.titolo;
  $("#hello").textContent = vista === "home"
    ? "Buongiorno · " + new Date().toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long" }) : "";
  $("#fab").classList.toggle("hidden", !v.fab || (vista === "acquisti" && vistaAcquisti === "magazzino") || !!selezione);
  if (v.fab) $("#fab span").textContent = vista === "acquisti" && vistaAcquisti === "omaggi" ? "Nuovo omaggio" : vista === "acquisti" && vistaAcquisti === "codici" ? "Nuovo prodotto" : v.fab[0];
  const nRich = somma(richiesteDaOrdinare(), x => x.qta);
  const tabAcq = $(".tabbar [data-view=acquisti]"); if (tabAcq) { if (nRich) tabAcq.dataset.badge = nRich; else delete tabAcq.dataset.badge; }
  if (selezione) { const esistenti = new Set((selezione.tipo === "acquisti" ? acquisti : vendite).map(x => x.id)); selezione.ids = new Set([...selezione.ids].filter(id => esistenti.has(id))); }
  if (serveConversione()) { $("#fab").classList.add("hidden"); renderConversione(); return; }
  ({ home: renderHome, acquisti: renderAcquisti, vendite: renderVendite, clienti: renderClienti, soldi: renderSoldi })[vista]();
  aggiornaSuggerimenti();
}

function sceltaNuovo() {
  sheetChiudi = null;
  $("#sheet-body").innerHTML = testataSheet("Cosa vuoi segnare?", false) + `
    <div class="sh-main">
      <div class="question">Cosa vuoi segnare?</div>
      <div class="stack" style="margin-top:16px">
        <button class="big-choice c-blue" id="n-vendita"><span class="bc-ico"></span><span><b>Ordine di una cliente</b><br><small>Cosa ha preso o cosa ti ha chiesto</small></span></button>
        <button class="big-choice c-orange" id="n-acquisto"><span class="bc-ico"></span><span><b>Ordine a Yves Rocher</b><br><small>Cosa hai comprato e quanto l'hai pagato</small></span></button>
      </div>
    </div>`;
  $("#sh-back").addEventListener("click", () => chiudiSheet());
  $("#n-vendita").addEventListener("click", () => apriVendita());
  $("#n-acquisto").addEventListener("click", () => apriAcquisto());
  apriSheet();
}

// Suggerimenti per prodotti e omaggi
function aggiornaSuggerimenti() {
  const prodotti = new Map();
  const metti = (n) => { n = String(n || "").trim(); if (n && n.length < 60 && !prodotti.has(chiave(n))) prodotti.set(chiave(n), n); };
  catalogo.filter(p => p.tipo !== "set").forEach(p => metti(p.nome));
  acquisti.forEach(a => (a.prodotti || []).forEach(p => metti(p.nome)));
  vendite.forEach(v => (v.righe || []).forEach(r => metti(r.nome)));
  $("#dl-set").innerHTML = catalogo.filter(v => v.tipo === "set").map(v => `<option value="${esc(v.nome)}">`).join("");
  $("#dl-prodotti").innerHTML = [...prodotti.values()].sort((a, b) => a.localeCompare(b, "it")).map(n => `<option value="${esc(n)}">`).join("");
  $("#dl-omaggi").innerHTML = giacenzaOmaggi(ordiniPerOmaggi(), movimenti).map(v => `<option value="${esc(v.nome)}">`).join("");
}
const ordiniPerOmaggi = () => [...acquistiComeOrdini(acquisti), ...venditeComeOrdini(vendite)];
const voceCatalogo = (nome) => catalogo.find(x => x.tipo !== "set" && chiave(x.nome) === chiave(nome));
const voceSet = (nome) => catalogo.find(x => x.tipo === "set" && chiave(x.nome) === chiave(nome));
// Codici Yves Rocher: ogni prodotto ha un codice per l'acquisto singolo e uno per il bundle
const normCodice = (c) => String(c ?? "").replace(/\s+/g, "").toUpperCase();
const voceDaCodice = (c) => { const k = normCodice(c); if (!k) return null;
  for (const v of catalogo) { if (v.tipo === "set") { if (normCodice(v.codiceSet) === k) return { voce: v, tipo: "set" }; continue; }
    if (normCodice(v.codiceSingolo) === k) return { voce: v, tipo: "singolo" }; if (normCodice(v.codiceBundle) === k) return { voce: v, tipo: "bundle" }; }
  return null; };
const codiceDi = (nome, tipo) => { const v = voceCatalogo(nome); return (tipo === "bundle" ? v?.codiceBundle : v?.codiceSingolo) || ""; };
const pezziBundleDi = (nome) => Number(voceCatalogo(nome)?.pezziBundle) || 0;
const costoDi = (nome, tipo) => { const v = voceCatalogo(nome); return (tipo === "bundle" ? v?.costoBundle : v?.costo) ?? ""; };

// ---------- Schermata a comparsa ----------
let sheetChiudi = null;
function apriSheet() { if (!$("#sheet").open) $("#sheet").showModal(); }
function chiudiSheet(forza) {
  if (!forza && sheetChiudi && !sheetChiudi()) return;
  sheetChiudi = null; eliminaCorrente = null; $("#sheet").close();
}
$("#sheet").addEventListener("cancel", (e) => { e.preventDefault(); chiudiSheet(); });
let eliminaCorrente = null;      // azione del pulsante "Elimina" in alto (ordini esistenti)
$("#sheet-body").addEventListener("click", (e) => { if (e.target.closest("#sh-del") && eliminaCorrente) eliminaCorrente(); });
function testataSheet(titolo, indietro, passi, conElimina) {
  return `<div class="sh-head"><button id="sh-back">${indietro ? "‹ Indietro" : "✕"}</button><div class="sh-title">${esc(titolo)}</div>
    ${conElimina && eliminaCorrente ? `<button id="sh-del" class="sh-del">Elimina</button>` : `<span style="min-width:64px"></span>`}</div>
    ${passi ? `<div class="sh-steps">${[1, 2, 3].map(n => `<span class="${n <= passi ? "on" : ""}"></span>`).join("")}</div>` : ""}`;
}
const mantieniScroll = (fn) => { const y = $(".sh-main")?.scrollTop || 0; fn(); const m = $(".sh-main"); if (m) m.scrollTop = y; };

// ---------- Elenco omaggi con − + e suggerimenti (usato in acquisti e vendite) ----------
function editorOmaggi(lista, pref, suggerimenti, segnaposto) {
  const presenti = new Set(lista.map(x => chiave(x.nome)));
  const sugg = suggerimenti.filter(x => !presenti.has(chiave(x.nome))).slice(0, 12);
  return `<div class="items">${lista.map((x, i) => `<div class="item gift-item"><div class="i-name">${esc(x.nome)}</div>
      <div class="stepper"><button data-${pref}-d="${i}" data-d="-1" aria-label="Uno in meno">−</button><b>${x.qta}</b>
      <button data-${pref}-d="${i}" data-d="1" aria-label="Uno in più">＋</button></div></div>`).join("")}</div>
    ${sugg.length ? `<div class="chips small-chips" style="margin-bottom:10px">${sugg.map(x =>
      `<button class="chip gift-chip" data-${pref}-s="${esc(x.nome)}">＋ ${esc(x.nome)}${x.giacenza !== undefined ? ` <span class="muted">· ne hai ${x.giacenza}</span>` : ""}</button>`).join("")}</div>` : ""}
    <div class="two-col"><input id="${pref}-nome" list="dl-omaggi" placeholder="${segnaposto}" autocomplete="off">
      <button class="c-gold" id="${pref}-add">＋ Aggiungi</button></div>`;
}
function collegaOmaggi(lista, pref, ridisegna, segna) {
  const aggiungi = (nome) => { const e = lista.find(x => chiave(x.nome) === chiave(nome)); if (e) e.qta++; else lista.push({ nome, qta: 1 }); segna(); ridisegna(); };
  $$(`[data-${pref}-d]`).forEach(b => b.addEventListener("click", () => {
    const x = lista[+b.getAttribute(`data-${pref}-d`)]; x.qta += Number(b.dataset.d);
    if (x.qta <= 0) lista.splice(lista.indexOf(x), 1);
    segna(); ridisegna();
  }));
  $$(`[data-${pref}-s]`).forEach(b => b.addEventListener("click", () => aggiungi(b.getAttribute(`data-${pref}-s`))));
  $(`#${pref}-add`)?.addEventListener("click", () => { const n = $(`#${pref}-nome`).value.trim(); if (!n) return $(`#${pref}-nome`).focus(); aggiungi(n); });
  $(`#${pref}-nome`)?.addEventListener("keydown", (e) => { if (e.key === "Enter") $(`#${pref}-add`).click(); });
}

// ---------- WhatsApp ----------
function apriWhatsApp(cliente, testo) {
  if (!cliente?.telefono && !confirm(`Non hai il numero di ${cliente?.nome || "questa cliente"}. Apro WhatsApp e scegli tu il contatto?`)) return;
  window.open(linkWhatsApp(cliente?.telefono, testo), "_blank");
}
// ---------- Messaggi alle clienti (personalizzabili in Riepilogo → Messaggi) ----------
const MESSAGGI = [
  { k: "consegna", titolo: "Prodotti arrivati", quando: "Quando avvisi una cliente che i suoi prodotti sono arrivati", segnaposto: ["nome", "prodotti"],
    testo: "Ciao {nome}, sono arrivati i tuoi prodotti Yves Rocher: {prodotti}. Quando ci vediamo per la consegna?" },
  { k: "pagamento", titolo: "Promemoria pagamento", quando: "Quando ricordi a una cliente il saldo", segnaposto: ["nome", "importo", "prodotti"],
    testo: "Ciao {nome}, ti ricordo il saldo di {importo} per {prodotti}. Fammi sapere quando ti è comodo, grazie." },
  { k: "auguri", titolo: "Auguri di compleanno", quando: "Il giorno del compleanno", segnaposto: ["nome"],
    testo: "Tanti auguri {nome}! Ti auguro una splendida giornata. Ho un piccolo pensiero per te: quando ci vediamo?" },
  { k: "riacquisto", titolo: "Prodotto in esaurimento", quando: "Quando un prodotto che ha preso sta per finire", segnaposto: ["nome", "prodotti"],
    testo: "Ciao {nome}, come ti trovi con {prodotti}? Dovrebbe essere quasi finito: vuoi che te lo riordini?" },
  { k: "catalogo", titolo: "Nuovo catalogo", quando: "Per le clienti che non senti da un po' e per il messaggio a tutte", segnaposto: ["nome"],
    testo: "Ciao {nome}, è uscito il nuovo catalogo Yves Rocher con diverse novità e promozioni. Vuoi che ti mandi qualche proposta?" },
  { k: "promozioni", titolo: "Promozioni", quando: "Messaggio a tutte le clienti", segnaposto: ["nome"],
    testo: "Ciao {nome}, in questi giorni Yves Rocher ha delle promozioni interessanti. Se ti serve qualcosa dimmelo e te lo ordino." },
  { k: "ordine", titolo: "Sto per ordinare", quando: "Messaggio a tutte le clienti prima di fare l'ordine", segnaposto: ["nome"],
    testo: "Ciao {nome}, nei prossimi giorni faccio l'ordine Yves Rocher: se ti serve qualcosa scrivimi pure." },
  { k: "libero", titolo: "Messaggio libero", quando: "Il pulsante “Scrivile” nella scheda cliente", segnaposto: ["nome"], testo: "Ciao {nome}, " }
];
const testoMessaggio = (k) => (impostazioni.messaggi || {})[k] ?? MESSAGGI.find(m => m.k === k).testo;
const componi = (k, valori) => testoMessaggio(k).replace(/\{(nome|prodotti|importo)\}/g, (_, x) => valori[x] ?? "");
const msgConsegna = (c, righe) => componi("consegna", { nome: primoNome(c), prodotti: elencoRighe(righe) });
const msgPagamento = (c, importo, righe) => componi("pagamento", { nome: primoNome(c), importo: euro(importo), prodotti: elencoRighe(righe) });
const msgAuguri = (c) => componi("auguri", { nome: primoNome(c) });
const msgRicontatto = (x) => x.tipo === "riacquisto" ? componi("riacquisto", { nome: primoNome(x.cliente), prodotti: x.prodotti }) : componi("catalogo", { nome: primoNome(x.cliente) });

function apriMessaggi() {
  const bozze = Object.fromEntries(MESSAGGI.map(m => [m.k, testoMessaggio(m.k)]));
  let modificato = false;
  sheetChiudi = () => !modificato || confirm("Uscire senza salvare i messaggi?");
  const esempio = { nome: "Giulia", prodotti: "Crema mani, Siero viso", importo: euro(38.5) };
  $("#sheet-body").innerHTML = testataSheet("Messaggi alle clienti", false) + `
    <div class="sh-main">
      <div class="question">Messaggi alle clienti</div>
      <p class="q-hint">Scrivili come li scriveresti tu. Le parole tra parentesi graffe le riempio io: tocca un riquadro per inserirle dove c'è il cursore.</p>
      ${MESSAGGI.map(m => `<div class="msg-card" data-m="${m.k}">
        <div class="row"><b>${m.titolo}</b><button class="link small-link" data-ripristina="${m.k}">Ripristina</button></div>
        <div class="hint" style="margin:0 0 8px">${m.quando}</div>
        <textarea data-testo="${m.k}" rows="3">${esc(bozze[m.k])}</textarea>
        <div class="chips small-chips" style="margin-top:8px">${m.segnaposto.map(x => `<button class="chip tag-chip" data-ins="${m.k}" data-x="${x}">{${x}}</button>`).join("")}</div>
        <div class="anteprima" data-ante="${m.k}"></div></div>`).join("")}
    </div>
    <div class="sh-foot"><button class="big primary" id="msg-salva">Salva i messaggi</button></div>`;
  const ante = (k) => { $(`[data-ante="${k}"]`).textContent = bozze[k].replace(/\{(nome|prodotti|importo)\}/g, (_, x) => esempio[x]); };
  MESSAGGI.forEach(m => ante(m.k));
  $("#sh-back").addEventListener("click", () => chiudiSheet());
  $$("[data-testo]").forEach(t => t.addEventListener("input", () => { bozze[t.dataset.testo] = t.value; modificato = true; ante(t.dataset.testo); }));
  $$("[data-ins]").forEach(b => b.addEventListener("click", () => {
    const t = $(`[data-testo="${b.dataset.ins}"]`), ins = `{${b.dataset.x}}`;
    const i = t.selectionStart ?? t.value.length, j = t.selectionEnd ?? i;
    t.value = t.value.slice(0, i) + ins + t.value.slice(j); t.focus(); t.setSelectionRange(i + ins.length, i + ins.length);
    t.dispatchEvent(new Event("input"));
  }));
  $$("[data-ripristina]").forEach(b => b.addEventListener("click", () => {
    const m = MESSAGGI.find(x => x.k === b.dataset.ripristina), t = $(`[data-testo="${m.k}"]`);
    t.value = m.testo; t.dispatchEvent(new Event("input"));
  }));
  $("#msg-salva").addEventListener("click", async () => {
    const salvati = {};
    for (const m of MESSAGGI) if (bozze[m.k].trim() && bozze[m.k] !== m.testo) salvati[m.k] = bozze[m.k];
    inBackground(setDoc(docImpostazioni(), { messaggi: salvati }, { merge: true }));
    chiudiSheet(true); avviso("Messaggi salvati");
  });
  apriSheet();
}

// ---------- Selezione di più ordini (per eliminarli insieme) ----------
const inSelezione = (tipo) => selezione?.tipo === tipo;
const casella = (tipo, id) => inSelezione(tipo) ? `<span class="sel-box ${selezione.ids.has(id) ? "on" : ""}">${selezione.ids.has(id) ? "✓" : ""}</span>` : "";
const intestazioneLista = (tipo, n) => n ? `<div class="lista-testa">${inSelezione(tipo)
  ? `<button class="link" data-sel-tutti="${tipo}">Seleziona tutti</button><button class="link" data-sel-fine>Fine</button>`
  : `<span></span><button class="link" data-sel-inizia="${tipo}">Seleziona</button>`}</div>` : "";
const barraSelezione = (tipo) => inSelezione(tipo) ? `<div class="barra-sel"><span>${plurale(selezione.ids.size, "selezionato", "selezionati")}</span>
  <span class="barra-az">${tipo === "acquisti" ? `<button class="c-green" data-sel-arrivati ${selezione.ids.size ? "" : "disabled"}>Arrivati</button>`
    : `<button class="c-green" data-sel-pagati ${selezione.ids.size ? "" : "disabled"}>Pagati</button><button class="c-orange" data-sel-consegnati ${selezione.ids.size ? "" : "disabled"}>Consegnati</button>`}
  <button class="danger-pieno" data-sel-elimina ${selezione.ids.size ? "" : "disabled"}>Elimina</button></span></div>` : "";
// segnare al volo, senza aprire l'ordine (sempre con "Annulla")
async function segnaArrivati(ids) {
  const mod = ids.map(id => acquistoDi(id)).filter(a => a && a.arrivato === false)
    .map(a => ({ ref: refAcquisto(a.id), prima: senzaId(a), dopo: { ...senzaId(a), arrivato: true, arrivatoIl: oggi() } }));
  if (!mod.length) return avviso("Erano già arrivati");
  await scriviConAnnulla(mod, mod.length === 1 ? "Segnato come arrivato" : `${mod.length} ordini segnati come arrivati`);
}
async function segnaPagati(ids) {
  const mod = ids.map(id => vendite.find(v => v.id === id)).filter(v => v && !isMia(v) && !v.pagato)
    .map(v => ({ ref: refVendita(v.id), prima: senzaId(v), dopo: { ...senzaId(v), pagato: true, pagatoIl: oggi() } }));
  if (!mod.length) return avviso("Erano già pagati");
  await scriviConAnnulla(mod, mod.length === 1 ? `${nomeVendita(vendite.find(v => v.id === ids[0]))}: pagato` : `${mod.length} ordini segnati come pagati`);
}
async function segnaConsegnati(ids) {
  const mod = ids.map(id => vendite.find(v => v.id === id)).filter(v => v && (v.righe || []).some(consegnabile))
    .map(v => ({ ref: refVendita(v.id), prima: senzaId(v), dopo: { ...senzaId(v), righe: v.righe.map(r => consegnabile(r) ? { ...r, consegnato: true } : r) } }));
  if (!mod.length) return avviso("Niente da consegnare");
  await scriviConAnnulla(mod, mod.length === 1 ? "Segnato come consegnato" : `${mod.length} ordini segnati come consegnati`);
}
function collegaSelezione(tipo, tuttiIds, apri) {
  $$("[data-sel-inizia]").forEach(b => b.addEventListener("click", () => { selezione = { tipo, ids: new Set() }; render(); }));
  $$("[data-sel-fine]").forEach(b => b.addEventListener("click", () => { selezione = null; render(); }));
  $$("[data-sel-tutti]").forEach(b => b.addEventListener("click", () => {
    const tutti = tuttiIds.every(id => selezione.ids.has(id)); selezione.ids = tutti ? new Set() : new Set(tuttiIds); render(); }));
  $$(`[data-${tipo === "acquisti" ? "acq" : "ven"}]`).forEach(el => el.addEventListener("click", () => {
    const id = el.dataset[tipo === "acquisti" ? "acq" : "ven"];
    if (!inSelezione(tipo)) return apri(id);
    selezione.ids.has(id) ? selezione.ids.delete(id) : selezione.ids.add(id); render();
  }));
  $("[data-sel-elimina]")?.addEventListener("click", () => tipo === "acquisti" ? eliminaAcquisti([...selezione.ids]) : eliminaVendite([...selezione.ids]));
  const fine = (f) => async () => { const ids = [...selezione.ids]; selezione = null; await f(ids); render(); };
  $("[data-sel-arrivati]")?.addEventListener("click", fine(segnaArrivati));
  $("[data-sel-pagati]")?.addEventListener("click", fine(segnaPagati));
  $("[data-sel-consegnati]")?.addEventListener("click", fine(segnaConsegnati));
  // pulsanti rapidi sulle schede: non aprono l'ordine
  $$("[data-rapido]").forEach(b => b.addEventListener("click", (e) => { e.stopPropagation();
    const [az, id] = b.dataset.rapido.split(":");
    ({ arrivato: segnaArrivati, pagato: segnaPagati, consegnato: segnaConsegnati })[az]([id]); }));
}
async function scriviMolte(mod, messaggio) {
  if (mod.length <= 450) return scriviConAnnulla(mod, messaggio);
  await applicaModifiche(mod); avviso(messaggio);
}
async function eliminaAcquisti(ids) {
  const set = new Set(ids);
  const collegate = vendite.filter(v => (v.righe || []).some(r => r.fonte && set.has(r.fonte.acquistoId)));
  if (!confirm(`Eliminare ${plurale(ids.length, "ordine a Yves Rocher", "ordini a Yves Rocher")}?` +
    (collegate.length ? `\n\nCancello anche quei prodotti dagli ordini di ${[...new Set(collegate.map(nomeVendita))].join(", ")}.` : "") +
    `\n\nPotrai annullare subito dopo.`)) return;
  const mod = acquisti.filter(a => set.has(a.id)).map(a => ({ ref: refAcquisto(a.id), prima: senzaId(a), dopo: null }));
  for (const v of collegate) { const righe = v.righe.filter(r => !(r.fonte && set.has(r.fonte.acquistoId)));   // spariscono, non tornano "da ordinare"
    mod.push({ ref: refVendita(v.id), prima: senzaId(v), dopo: righe.length ? { ...senzaId(v), righe } : null }); }
  selezione = null;
  await scriviMolte(mod, `${plurale(ids.length, "ordine eliminato", "ordini eliminati")}`);
}
async function eliminaVendite(ids) {
  const set = new Set(ids);
  if (!confirm(`Eliminare ${plurale(ids.length, "vendita", "vendite")}? I prodotti presi dal magazzino tornano disponibili.\n\nPotrai annullare subito dopo.`)) return;
  selezione = null;
  await scriviMolte(vendite.filter(v => set.has(v.id)).map(v => ({ ref: refVendita(v.id), prima: senzaId(v), dopo: null })),
    `${plurale(ids.length, "vendita eliminata", "vendite eliminate")}`);
}

// ---------- Scritture con Annulla ----------
// Le scritture si applicano subito sul telefono; Firebase le manda al server appena c'è rete.
// Non aspetto la conferma del server: con rete lenta o assente il salvataggio restava "appeso".
function inBackground(promessa) {
  promessa.catch(err => { console.error(err); avviso(`Non sono riuscita a salvare: ${err?.code === "permission-denied" ? "accesso non consentito, esci e rientra" : (err?.message || err)}`); });
}
async function scriviConAnnulla(modifiche, messaggio) {
  // modifiche: [{ ref, prima (oggetto o null), dopo (oggetto o null) }]
  const b = writeBatch(db);
  try { modifiche.forEach(m => m.dopo ? b.set(m.ref, pulisci(m.dopo)) : b.delete(m.ref)); }   // pulisci: niente campi vuoti che Firebase rifiuta
  catch (err) {                          // dato non valido: lo dico e lascio la scheda aperta, così non si perde niente
    console.error(err); $$(".sh-foot button").forEach(x => { x.disabled = false; });
    avviso(`Non sono riuscita a salvare: ${err?.message || err}`); throw err;
  }
  inBackground(b.commit());
  if (messaggio) avviso(messaggio, async () => {
    const u = writeBatch(db);
    modifiche.forEach(m => m.prima ? u.set(m.ref, pulisci(m.prima)) : u.delete(m.ref));
    inBackground(u.commit());
  });
}
const senzaId = ({ id, ...resto }) => resto;
const refVendita = (id) => doc(col("vendite"), id);
const refAcquisto = (id) => doc(col("acquisti"), id);
// Soglia di spesa mensile per gli acquisti (0 = spenta)
const sogliaAcquisti = () => impostazioni.sogliaAcquisti === undefined || impostazioni.sogliaAcquisti === null ? 250 : Number(impostazioni.sogliaAcquisti) || 0;
const spesoMese = (mese, escludiId, extra = 0) => Math.round((somma(acquisti.filter(a => String(a.data || "").startsWith(mese) && a.id !== escludiId), totaleAcquisto) + extra) * 100) / 100;
function bannerSoglia(mese = oggi().slice(0, 7)) {
  const soglia = sogliaAcquisti(); if (!soglia) return "";
  const speso = spesoMese(mese), perc = speso / soglia;
  if (perc < 0.8) return "";
  const nome = new Date(mese + "-01T00:00").toLocaleDateString("it-IT", { month: "long" });
  return `<div class="banner ${perc >= 1 ? "rosso" : ""}" style="display:block">${perc >= 1 ? "" : ""} ${perc >= 1 ? `Hai superato la soglia: a ${nome} hai speso <b>${euro(speso)}</b> in acquisti (soglia ${euro(soglia)}). Da qui sugli ordini paghi anche la tassa.`
    : `A ${nome} hai già speso <b>${euro(speso)}</b> in acquisti: oltre ${euro(soglia)} paghi anche la tassa`}
    <div class="progress" style="margin-top:8px"><span style="width:${Math.min(100, Math.round(perc * 100))}%;background:${perc >= 1 ? "var(--red)" : "var(--gold)"}"></span></div></div>`;
}
// ---------- Livelli: in base a quanto vende alle clienti nel periodo ----------
const LIVELLI_BASE = { periodo: "trimestre", soglie: { base: 150, expert: 750, prestige: 1000 } };
const prefLivelli = () => { const l = impostazioni.livelli || {}; return { periodo: "trimestre", soglie: { ...LIVELLI_BASE.soglie, ...(l.soglie || {}) } }; };
const NOMI_PERIODO = { mese: "questo mese", trimestre: "questo trimestre", anno: "quest'anno", sempre: "da sempre" };
function periodoDi(dataIso, periodo) {        // chiave del periodo che contiene la data
  const d = String(dataIso || ""), y = d.slice(0, 4), m = Number(d.slice(5, 7));
  return periodo === "mese" ? d.slice(0, 7) : periodo === "trimestre" ? `${y}-T${Math.ceil(m / 3)}` : periodo === "anno" ? y : "sempre";
}
function nomePeriodo(chiaveP, periodo) {
  if (periodo === "mese") return new Date(chiaveP + "-01T00:00").toLocaleDateString("it-IT", { month: "long", year: "numeric" });
  if (periodo === "trimestre") { const [y, t] = chiaveP.split("-T"); return `${["gennaio–marzo", "aprile–giugno", "luglio–settembre", "ottobre–dicembre"][t - 1]} ${y}`; }
  return periodo === "anno" ? chiaveP : "da sempre";
}
function fineTrimestre(chiaveT) {          // "2026-T4" -> "2026-12-31"
  const [y, t] = chiaveT.split("-T").map(Number);
  return new Date(Date.UTC(y, t * 3, 0)).toISOString().slice(0, 10);
}
const giorniTra = (a, b) => Math.round((Date.parse(b + "T00:00Z") - Date.parse(a + "T00:00Z")) / 86400000);
const VICINO = 0.25;   // "vicina" al livello dopo = le manca meno del 25% della soglia
const valoreLivello = (a) => somma(a.prodotti || [], p => {
  if (p.regalo || p.daOmaggio || p.apertoDa || (p.costoFisso !== undefined && p.costoFisso !== null)) return 0;
  const prezzo = numIt(p.prezzo) || Number(p.valoreSet) || (p.confezione ? Number(p.confezione.valore) || 0 : numIt(voceCatalogo(p.nome)?.prezzo));
  return prezzo * qtaDi(p);
});
function statoLivello(dataRif = oggi()) {
  const { periodo, soglie } = prefLivelli(), k = periodoDi(dataRif, periodo);
  // "Se vendi tutto" di ogni ordine a Yves Rocher del trimestre (data dell'ordine): prezzi di vendita × quantità,
  // senza regali/omaggi, senza il contenuto dei calendari aperti (conta il calendario) e senza i prodotti rimessi da un ordine cliente
  const speso = Math.round(somma(acquisti.filter(a => a.id !== ID_OMAGGI_VENDITA && periodoDi(a.data, periodo) === k), valoreLivello) * 100) / 100;
  const scala = [["Base", soglie.base, "lv-base"], ["Expert", soglie.expert, "lv-expert"], ["Prestige", soglie.prestige, "lv-prestige"]];
  let i = -1; scala.forEach(([, da], j) => { if (speso >= da) i = j; });
  const prossimo = scala[i + 1] || null;
  return { periodo, chiave: k, nomePeriodo: nomePeriodo(k, periodo), speso, scala, indice: i,
    nome: i >= 0 ? scala[i][0] : null, classe: i >= 0 ? scala[i][2] : "lv-nessuno", prossimo, mancano: prossimo ? Math.round((prossimo[1] - speso) * 100) / 100 : 0,
    fine: fineTrimestre(k), corrente: k === periodoDi(oggi(), periodo), giorniFine: giorniTra(oggi(), fineTrimestre(k)) };
}
// Chi e cosa rende di più nel trimestre (per guadagno)
function classificaTrimestre(dataRif) {
  const k = periodoDi(dataRif, "trimestre"), indice = indiceProdotti(acquisti), cl = new Map(), pr = new Map();
  for (const v of vendite) {
    if (isMia(v) || periodoDi(v.data, "trimestre") !== k) continue;
    const c = calcolaVendita(v, indice);
    if (v.clienteId !== STORICO) { const x = cl.get(v.clienteId) || { nome: nomeVendita(v), venduto: 0, guadagno: 0, n: 0 };
      x.venduto += c.totale; x.guadagno += c.guadagno; x.n++; cl.set(v.clienteId, x); }
    const lordo = somma(v.righe || [], r => (Number(r.prezzo) || 0) * qtaDi(r)), f = lordo > 0 ? c.totale / lordo : 1;
    for (const r of v.righe || []) {
      const nome = String(r.nome || "").trim(); if (!nome) continue;
      const kk = nome.toLowerCase(), x = pr.get(kk) || { nome, pezzi: 0, venduto: 0, guadagno: 0, senzaCosto: false };
      const ric = (Number(r.prezzo) || 0) * qtaDi(r) * f, co = costoRiga(r, indice);
      x.pezzi += qtaDi(r); x.venduto += ric; if (co === null) x.senzaCosto = true; else x.guadagno += ric - co;
      pr.set(kk, x);
    }
  }
  const ord = (m) => [...m.values()].sort((a, b) => b.guadagno - a.guadagno || b.venduto - a.venduto).slice(0, 5);
  return { nome: nomePeriodo(k, "trimestre"), clienti: ord(cl), prodotti: ord(pr) };
}
function htmlClassifica(dataRif) {
  const C = classificaTrimestre(dataRif);
  if (!C.clienti.length && !C.prodotti.length) return "";
  const riga = (i, nome, sub, val) => `<div class="top-riga"><span class="top-pos">${i + 1}</span><span class="top-nome"><b>${esc(nome)}</b><span class="sub">${sub}</span></span><b class="num top-val">${val}</b></div>`;
  const gColore = (g) => `<span style="color:${g >= 0 ? "var(--green)" : "var(--red)"}">${euro(Math.round(g * 100) / 100)}</span>`;
  return `<div class="section"><h2>I migliori</h2><span class="count c-blue" style="text-transform:capitalize">${esc(C.nome)}</span></div>
    ${C.clienti.length ? `<div class="card"><div class="livello-eti">Clienti · per guadagno</div>
      ${C.clienti.map((x, i) => riga(i, x.nome, `${x.n} ${x.n === 1 ? "ordine" : "ordini"} · venduto ${euro(Math.round(x.venduto * 100) / 100)}`, gColore(x.guadagno))).join("")}</div>` : ""}
    ${C.prodotti.length ? `<div class="card"><div class="livello-eti">Prodotti · per guadagno</div>
      ${C.prodotti.map((x, i) => riga(i, x.nome, `${x.pezzi} ${x.pezzi === 1 ? "pezzo" : "pezzi"} · venduto ${euro(Math.round(x.venduto * 100) / 100)}${x.senzaCosto ? " · in parte da ordinare" : ""}`, gColore(x.guadagno))).join("")}
      <div class="hint" style="margin-top:8px">Il guadagno conta solo i pezzi di cui conosci già il costo.</div></div>` : ""}`;
}
function htmlLivello(dataRif, compatto) {
  const L = statoLivello(dataRif), [b, e, p] = L.scala.map(x => x[1]);
  const vicina = L.corrente && L.prossimo && L.giorniFine <= 21 && L.mancano <= L.prossimo[1] * VICINO;
  const riemp = (da, a) => Math.max(0, Math.min(100, Math.round((L.speso - da) / (a - da) * 100)));
  const segmenti = [riemp(b, e), riemp(e, p), riemp(p, p * 1.5)];
  return `<div class="card livello-card ${L.classe}">
    <div class="livello-testa"><div><div class="livello-eti">Livello · ${esc(L.nomePeriodo)}</div>
      <div class="livello-nome">${L.nome || "Nessun livello"}</div></div>
      <div style="text-align:right"><div class="livello-eti">Ordini Yves Rocher</div><div class="num" style="font:600 22px var(--serif)">${euro(L.speso)}</div></div></div>
    <div class="livello-scala">${segmenti.map(x => `<div><span style="width:${x}%"></span></div>`).join("")}</div>
    <div class="livello-tacche">${L.scala.map(([n, da], j) => `<span class="${j <= L.indice ? "on" : ""}">${n} · ${euro(da).replace(",00", "")}</span>`).join("")}</div>
    ${vicina
      ? `<div class="livello-avviso">${L.giorniFine === 0 ? "Oggi è l'ultimo giorno del trimestre" : `Mancano ${L.giorniFine} ${L.giorniFine === 1 ? "giorno" : "giorni"} alla fine del trimestre`}: con <b>${euro(L.mancano)}</b> di ordini a Yves Rocher arrivi a ${L.prossimo[0]}.</div>`
      : L.corrente && !compatto ? `<div class="hint" style="margin-top:8px">Il trimestre finisce il ${dataLunga(L.fine)} (tra ${L.giorniFine} giorni).</div>` : ""}
    ${compatto || vicina ? "" : `<div class="hint" style="margin-top:10px">${L.prossimo ? `Mancano <b>${euro(L.mancano)}</b> di ordini a Yves Rocher (a prezzo di vendita) per arrivare al livello ${L.prossimo[0]}.` : "Hai raggiunto il livello più alto."}</div>`}
    ${compatto && L.prossimo && !vicina ? `<div class="hint" style="margin-top:8px">Mancano ${euro(L.mancano)} al livello ${L.prossimo[0]}</div>` : ""}
  </div>`;
}

// Richieste delle clienti non ancora ordinate, raggruppate per prodotto
function richiesteDaOrdinare() {
  const m = new Map();
  for (const v of vendite) for (const r of v.righe || []) if (rigaDaOrdinare(r)) {
    const k = chiave(r.nome);
    if (!m.has(k)) m.set(k, { nome: r.nome, qta: 0, chi: [], codice: "" });
    if (r.codice && !m.get(k).codice) m.get(k).codice = r.codice;
    const g = m.get(k); g.qta += qtaDi(r); g.chi.push(nomeVendita(v).split(" ")[0] + (qtaDi(r) > 1 ? ` (${qtaDi(r)})` : ""));
  }
  return [...m.values()].sort((a, b) => a.nome.localeCompare(b.nome, "it"));
}
function riquadroDaOrdinare() {
  const r = richiesteDaOrdinare(); if (!r.length) return "";
  return `<div class="card da-ordinare-box"><div class="row"><h3>Da ordinare</h3><span class="count c-blue">${somma(r, x => x.qta)}</span></div>
    <div class="sub" style="margin-bottom:8px">Le cose che ti hanno chiesto le clienti e che non hai ancora ordinato.</div>
    ${r.map(x => { const cod = x.codice || codiceDi(x.nome, "singolo"); return `<div class="money-row"><span><b>${x.qta > 1 ? x.qta + "× " : ""}${esc(x.nome)}</b><br><span class="muted" style="font-size:14px">per ${esc(x.chi.join(", "))}</span></span>
      ${cod ? `<span class="cod-tag">${esc(cod)}</span>` : `<span class="cod-tag manca">senza codice</span>`}</div>`; }).join("")}
    <div class="actions"><button class="primary" data-ordina-ora>Ordinale a Yves Rocher</button></div></div>`;
}
const ricontatti = () => daRicontattare(clienti, venditeComeOrdini(vendite), oggi(), Number(impostazioni.giorniRicontatto) || 0);
const venditeCliente = (c) => {
  const k = chiave(c.nome);
  return vendite.filter(v => v.clienteId === c.id || (v.clienteId === STORICO && String(v.clientiStorico || "").split(",").map(chiave).includes(k)));
};

// =====================================================================
// ACQUISTI (ordini a Yves Rocher)
// =====================================================================
function renderAcquisti() {
  let h = `<div class="segmented seg4">${[["ordini", "", "Ordini"], ["magazzino", "", "Magazzino"], ["codici", "", "Codici"], ["omaggi", "", "Omaggi"]]
    .map(([k, i, t]) => `<button data-va="${k}" class="${vistaAcquisti === k ? "on" : ""}"><span>${i}</span>${t}</button>`).join("")}</div>`;
  if (vistaAcquisti === "ordini") h += bannerSoglia() + riquadroDaOrdinare() + htmlListaAcquisti();
  else if (vistaAcquisti === "magazzino") h += htmlMagazzino();
  else if (vistaAcquisti === "codici") h += htmlCodici();
  else h += htmlOmaggi();
  $("#view").innerHTML = h;
  $$("[data-va]").forEach(b => b.addEventListener("click", () => { vistaAcquisti = b.dataset.va; selezione = null; render(); }));
  if (vistaAcquisti === "ordini") collegaSelezione("acquisti", acquisti.map(a => a.id), (id) => apriAcquisto(acquistoDi(id)));
  $("[data-ordina-ora]")?.addEventListener("click", () => apriAcquisto(null, { richieste: true }));
  if (vistaAcquisti === "magazzino") $$("[data-vendi]").forEach(b => b.addEventListener("click", () => {
    const g = magazzino(acquisti, vendite)[+b.dataset.vendi]; apriVendita(null, { prodotto: g });
  }));
  if (vistaAcquisti === "magazzino") $$("[data-om-vendi]").forEach(b => b.addEventListener("click", () => omaggioInMagazzino(b.dataset.omVendi, true)));
  if (vistaAcquisti === "magazzino") $$("[data-togli]").forEach(b => b.addEventListener("click", () => togliUno(magazzino(acquisti, vendite)[+b.dataset.togli])));
  if (vistaAcquisti === "magazzino") $$("[data-apri-mag]").forEach(b => b.addEventListener("click", () => apriContenuto(magazzino(acquisti, vendite)[+b.dataset.apriMag])));
  if (vistaAcquisti === "omaggi") collegaVistaOmaggi();
  if (vistaAcquisti === "codici") collegaCodici();
}

function assegnatiAcquisto(a) {
  const tot = somma(a.prodotti || [], p => p.confezione ? 0 : qtaDi(p) - (Number(p.aperti) || 0) - (Number(p.tolti) || 0));
  let usati = 0;
  for (const v of vendite) for (const r of v.righe || []) if (r.fonte?.acquistoId === a.id && !a.prodotti.find(p => p.id === r.fonte.prodottoId)?.confezione) usati += qtaDi(r);
  return { tot, usati };
}

function htmlListaAcquisti() {
  if (!acquisti.length) return `<div class="empty"><div class="e-ico"></div><b>Nessun ordine a Yves Rocher</b><br>Tocca “Ordine a Yves Rocher” per segnare cosa hai comprato.</div>`;
  let h = intestazioneLista("acquisti", acquisti.length), meseCorr = "";
  for (const a of acquisti) {
    if (a.id === ID_OMAGGI_VENDITA) continue;   // contenitore tecnico degli omaggi messi in vendita: non è un ordine vero
    const m = String(a.data || "").slice(0, 7);
    if (m !== meseCorr) { meseCorr = m; h += `<div class="section"><h2 style="text-transform:capitalize">${new Date(m + "-01T00:00").toLocaleDateString("it-IT", { month: "long", year: "numeric" })}</h2></div>`; }
    const { tot, usati } = assegnatiAcquisto(a);
    h += `<div class="card b-orange tap ${inSelezione("acquisti") && selezione.ids.has(a.id) ? "scelta" : ""}" data-acq="${a.id}">
      <div class="row"><h3>${casella("acquisti", a.id)}${dataLunga(a.data)}${a.numeroOrdine ? ` <span class="muted" style="font-weight:500;font-size:15px">· n° ${esc(a.numeroOrdine)}</span>` : ""}</h3>
        <span class="amount num">${fatturaInAttesa(a) ? `<span class="stima-eti">stima</span> ` : ""}${euro(totaleAcquisto(a))}</span></div>
      <div class="sub">${esc((a.prodotti || []).map(p => `${qtaDi(p) > 1 ? qtaDi(p) + "× " : ""}${p.nome}`).join(", ")) || "Nessun prodotto"}</div>
      ${fatturaInAttesa(a) ? `<span class="badge c-gold">Fattura da segnare</span>` : ""}
      ${a.arrivato === false ? `<span class="badge c-blue">${giorniDa(a.data) > 0 ? `In arrivo da ${plurale(giorniDa(a.data), "giorno", "giorni")}` : "In arrivo · ordinato oggi"}</span>` : `<span class="badge c-green">✓ Arrivato</span>`}
      ${tot ? `<span class="badge ${usati >= tot ? "c-green" : "c-gold"}">${usati >= tot ? "✓ Tutto assegnato" : a.arrivato === false ? `${tot - usati} di ${tot} da assegnare` : `${tot - usati} di ${tot} in magazzino`}</span>` : ""}
      ${(a.omaggiRicevuti || []).length ? `<span class="badge c-gold">Omaggi ${somma(a.omaggiRicevuti, x => x.qta)}</span>` : ""}
      ${(a.prodotti || []).some(p => p.codice) ? `<span class="badge c-blue">codici</span>` : ""}
      ${a.arrivato === false && !inSelezione("acquisti") ? `<button class="rapido c-green" data-rapido="arrivato:${a.id}">Segna come arrivato</button>` : ""}
    </div>`;
  }
  return h + barraSelezione("acquisti");
}

// =====================================================================
// CODICI PRODOTTO (catalogo)
// =====================================================================
let cercaCodici = "";
function htmlCodici() {
  const q = chiave(cercaCodici), qc = normCodice(cercaCodici);
  const trova = (v) => !q || chiave(v.nome).includes(q) || [v.codiceSingolo, v.codiceBundle, v.codiceSet].some(c => normCodice(c).includes(qc)) || (v.componenti || []).some(c => chiave(c.nome).includes(q));
  const tutti = [...catalogo].filter(v => v.nome).sort((a, b) => a.nome.localeCompare(b.nome, "it")).filter(trova);
  const lista = tutti.filter(v => v.tipo !== "set"), sets = tutti.filter(v => v.tipo === "set");
  const conCodice = catalogo.filter(v => v.codiceSingolo || v.codiceBundle || v.codiceSet).length;
  let h = `<p class="section-hint" style="margin-top:0">I codici per ordinare su Yves Rocher. Si salvano da soli quando li scrivi in un ordine; qui puoi aggiungerli o correggerli.</p>
    <input type="search" id="cerca-cod" class="search" placeholder="Cerca per nome o codice" value="${esc(cercaCodici)}">
    <div class="hint" style="margin:-6px 2px 12px">${plurale(conCodice, "prodotto ha", "prodotti hanno")} un codice salvato</div>`;
  if (sets.length) {
    h += `<div class="section"><h2>Set</h2></div>`;
    for (const v of sets) h += `<div class="card tap cod-card" data-cat="${esc(v.id)}"><div class="row"><h3><span class="tag-set">Set</span>${esc(v.nome)}</h3>
        ${v.costoSet ? `<span class="muted num" style="font-size:14px">costo ${euro(v.costoSet)}</span>` : ""}</div>
      <div class="sub">${esc((v.componenti || []).map(c => (c.pezzi > 1 ? c.pezzi + "× " : "") + c.nome).join(" + "))}</div>
      <div class="cod-coppia uno"><button class="cod-pill ${v.codiceSet ? "" : "manca"}" data-copia="${esc(v.codiceSet || "")}"><small>Codice del set</small><b>${esc(v.codiceSet || "—")}</b></button></div></div>`;
    if (lista.length) h += `<div class="section"><h2>Prodotti</h2></div>`;
  }
  if (!lista.length && !sets.length) return h + `<div class="empty"><div class="e-ico"></div><b>${q ? "Nessun prodotto trovato" : "Nessun codice ancora"}</b><br>Tocca “Nuovo prodotto” o scrivi i codici quando fai un ordine.</div>`;
  for (const v of lista) {
    h += `<div class="card tap cod-card" data-cat="${esc(v.id)}"><div class="row"><h3>${esc(v.nome)}</h3>${v.prezzo ? `<span class="muted num" style="font-size:14px">vendi a ${euro(v.prezzo)}</span>` : ""}</div>
      <div class="cod-coppia">
        <button class="cod-pill ${v.codiceSingolo ? "" : "manca"}" data-copia="${esc(v.codiceSingolo || "")}"><small>Singolo</small><b>${esc(v.codiceSingolo || "—")}</b></button>
        <button class="cod-pill ${v.codiceBundle ? "" : "manca"}" data-copia="${esc(v.codiceBundle || "")}"><small>Bundle${v.pezziBundle ? ` · ${v.pezziBundle} pz` : ""}</small><b>${esc(v.codiceBundle || "—")}</b></button>
      </div></div>`;
  }
  return h;
}
function collegaCodici() {
  $("#cerca-cod")?.addEventListener("input", (e) => { cercaCodici = e.target.value; const pos = e.target.selectionStart; render(); const i = $("#cerca-cod"); i.focus(); i.setSelectionRange(pos, pos); });
  $$("[data-copia]").forEach(b => b.addEventListener("click", async (e) => {
    e.stopPropagation(); const c = b.dataset.copia;
    if (!c) { const v = catalogo.find(x => x.id === b.closest("[data-cat]").dataset.cat); v?.tipo === "set" ? apriSetCatalogo(v) : apriProdottoCatalogo(v); return; }
    try { await navigator.clipboard.writeText(c); avviso(`Codice ${c} copiato`); } catch { alert(c); }
  }));
  $$("[data-cat]").forEach(el => el.addEventListener("click", () => { const v = catalogo.find(x => x.id === el.dataset.cat); v?.tipo === "set" ? apriSetCatalogo(v) : apriProdottoCatalogo(v); }));
}
function sceltaNuovoCodice() {
  sheetChiudi = null;
  $("#sheet-body").innerHTML = testataSheet("Aggiungi", false) + `<div class="sh-main"><div class="question">Cosa vuoi aggiungere?</div>
    <div class="stack" style="margin-top:16px">
      <button class="big-choice" id="nc-prod"><span><b>Un prodotto</b><br><small>Con il codice singolo e quello del bundle</small></span></button>
      <button class="big-choice" id="nc-set"><span><b>Un set</b><br><small>Più prodotti diversi venduti insieme a un prezzo più basso</small></span></button></div></div>`;
  $("#sh-back").addEventListener("click", () => chiudiSheet());
  $("#nc-prod").addEventListener("click", () => apriProdottoCatalogo());
  $("#nc-set").addEventListener("click", () => apriSetCatalogo());
  apriSheet();
}

function apriSetCatalogo(v) {
  const comps = (v?.componenti || []).map(c => ({ ...c }));
  while (comps.length < 2) comps.push({ nome: "", valore: "", pezzi: 1 });
  sheetChiudi = null;
  const disegna = () => {
    $("#sheet-body").innerHTML = testataSheet(v ? "Set" : "Nuovo set", false) + `
      <div class="sh-main"><div class="question">${v ? esc(v.nome) : "Nuovo set"}</div>
        <p class="q-hint">Set, calendario o cofanetto: più prodotti comprati insieme a un prezzo solo. Quando lo ordini, il costo lo divido tra i prodotti in base al prezzo di vendita.</p>
        <div class="yesno">
          <label style="margin-top:0">Nome del set</label><input id="sc-nome" value="${esc(v?.nome)}" placeholder="Es. Crema viso + crema mani" autocomplete="off">
          <div class="grid2"><div><label>Codice del set</label><input id="sc-cod" class="cod-in" value="${esc(v?.codiceSet || "")}" autocapitalize="characters" spellcheck="false" autocomplete="off"></div>
            <div><label>Costo del set</label><input id="sc-costo" inputmode="decimal" value="${esc(inIt(v?.costoSet ?? ""))}" placeholder="€"></div></div>
          <div class="set-righe set-righe-testa" style="margin-top:14px"><span>Prodotto dentro</span><span>Pezzi</span><span>Vendi a €</span></div>
          ${comps.map((c, j) => `<div class="set-righe" style="margin-bottom:8px"><input data-scn="${j}" list="dl-prodotti" value="${esc(c.nome)}" placeholder="Prodotto" autocomplete="off">
            <input data-scp="${j}" inputmode="numeric" value="${esc(c.pezzi || 1)}" aria-label="Pezzi">
            <input data-scv="${j}" inputmode="decimal" value="${esc(inIt(c.valore))}" placeholder="€"></div>`).join("")}
          <button class="link" id="sc-riga">+ Altro prodotto</button></div>
        ${v ? `<button class="danger" id="sc-del" style="width:100%;margin-top:6px">Togli dall'elenco</button>` : ""}</div>
      <div class="sh-foot"><button class="big primary" id="sc-salva">Salva</button></div>`;
    const leggi = () => { $$("[data-scn]").forEach(i => { comps[+i.dataset.scn].nome = i.value; }); $$("[data-scv]").forEach(i => { comps[+i.dataset.scv].valore = i.value; }); $$("[data-scp]").forEach(i => { comps[+i.dataset.scp].pezzi = i.value; }); };
    $("#sh-back").addEventListener("click", () => chiudiSheet());
    $("#sc-riga").addEventListener("click", () => { const n = $("#sc-nome").value, k = $("#sc-cod").value, c = $("#sc-costo").value; leggi(); comps.push({ nome: "", valore: "", pezzi: 1 }); disegna();
      $("#sc-nome").value = n; $("#sc-cod").value = k; $("#sc-costo").value = c; });
    $("#sc-salva").addEventListener("click", async () => {
      leggi(); const nome = $("#sc-nome").value.trim(); if (!nome) return $("#sc-nome").focus();
      const componenti = comps.filter(c => String(c.nome).trim()).map(c => ({ nome: c.nome.trim(), valore: numIt(c.valore), pezzi: Math.max(1, parseInt(c.pezzi) || 1) }));
      if (!componenti.length || somma(componenti, c => c.pezzi) < 2) return avviso("Scrivi almeno due prodotti che ci sono dentro");
      const dati = { nome, tipo: "set", codiceSet: normCodice($("#sc-cod").value) || null, costoSet: numIt($("#sc-costo").value) || null, componenti };
      const id = slug("set " + nome), mod = [{ ref: doc(col("catalogo"), id), prima: v && v.id === id ? senzaId(v) : null, dopo: dati }];
      if (v && v.id !== id) mod.push({ ref: doc(col("catalogo"), v.id), prima: senzaId(v), dopo: null });
      await scriviConAnnulla(mod, v ? "Set aggiornato" : "Set aggiunto"); chiudiSheet(true);
    });
    $("#sc-del")?.addEventListener("click", async () => {
      if (!confirm(`Togliere il set “${v.nome}” dall'elenco? Gli ordini già fatti non cambiano.`)) return;
      await scriviConAnnulla([{ ref: doc(col("catalogo"), v.id), prima: senzaId(v), dopo: null }], "Tolto dall'elenco"); chiudiSheet(true);
    });
  };
  disegna(); apriSheet();
}

function apriProdottoCatalogo(v) {
  sheetChiudi = null;
  $("#sheet-body").innerHTML = testataSheet(v ? "Prodotto" : "Nuovo prodotto", false) + `
    <div class="sh-main"><div class="question">${v ? esc(v.nome) : "Nuovo prodotto"}</div>
      <div class="yesno">
        <label style="margin-top:0">Nome del prodotto</label><input id="pc-nome" value="${esc(v?.nome)}" placeholder="Es. Crema mani pelli secche" list="dl-prodotti" autocomplete="off">
        <div class="grid2"><div><label>Codice singolo</label><input id="pc-sing" class="cod-in" value="${esc(v?.codiceSingolo || "")}" placeholder="Es. 12345" autocapitalize="characters" spellcheck="false" autocomplete="off"></div>
          <div><label>Codice bundle</label><input id="pc-bund" class="cod-in" value="${esc(v?.codiceBundle || "")}" placeholder="Es. 67890" autocapitalize="characters" spellcheck="false" autocomplete="off"></div></div>
        <label>Quanti pezzi ci sono in un bundle? (facoltativo)</label><input id="pc-pz" inputmode="numeric" value="${esc(v?.pezziBundle || "")}" placeholder="Es. 3">
        <div class="grid2"><div><label>Costo singolo</label><input id="pc-costo" inputmode="decimal" value="${esc(inIt(v?.costo ?? ""))}" placeholder="€"></div>
          <div><label>Costo a pezzo nel bundle</label><input id="pc-costob" inputmode="decimal" value="${esc(inIt(v?.costoBundle ?? ""))}" placeholder="€"></div></div>
        <label>Prezzo di vendita</label><input id="pc-prezzo" inputmode="decimal" value="${esc(inIt(v?.prezzo ?? ""))}" placeholder="€">
        <div class="hint">Costo e prezzo li uso solo per proporteli quando fai un ordine: li puoi sempre cambiare.</div>
      </div>
      ${v ? `<button class="danger" id="pc-del" style="width:100%;margin-top:6px">Togli dall'elenco</button>` : ""}
    </div>
    <div class="sh-foot"><button class="big primary" id="pc-salva">✓ Salva</button></div>`;
  $("#sh-back").addEventListener("click", () => chiudiSheet());
  $("#pc-salva").addEventListener("click", async () => {
    const nome = $("#pc-nome").value.trim(); if (!nome) return $("#pc-nome").focus();
    const cs = normCodice($("#pc-sing").value), cb = normCodice($("#pc-bund").value);
    for (const [c, tipo] of [[cs, "singolo"], [cb, "bundle"]]) {
      const altro = c && voceDaCodice(c);
      if (altro && chiave(altro.voce.nome) !== chiave(v?.nome || nome) && !confirm(`Il codice ${c} è già usato per “${altro.voce.nome}” (${altro.tipo}). Lo uso lo stesso?`)) return;
    }
    const dati = { nome, codiceSingolo: cs || null, codiceBundle: cb || null, pezziBundle: parseInt($("#pc-pz").value) || null,
      costo: numIt($("#pc-costo").value) || null, costoBundle: numIt($("#pc-costob").value) || null, prezzo: numIt($("#pc-prezzo").value) || null };
    const nuovoRef = doc(col("catalogo"), slug(nome));
    const mod = [{ ref: nuovoRef, prima: v && slug(nome) === v.id ? senzaId(v) : null, dopo: { ...(v && slug(nome) === v.id ? senzaId(v) : {}), ...dati } }];
    if (v && v.id !== slug(nome)) mod.push({ ref: doc(col("catalogo"), v.id), prima: senzaId(v), dopo: null });   // nome cambiato
    await scriviConAnnulla(mod, v ? "✓ Prodotto aggiornato" : "Prodotto aggiunto");
    chiudiSheet(true);
  });
  $("#pc-del")?.addEventListener("click", async () => {
    if (!confirm(`Togliere “${v.nome}” dall'elenco dei codici? Gli ordini già fatti non cambiano.`)) return;
    await scriviConAnnulla([{ ref: doc(col("catalogo"), v.id), prima: senzaId(v), dopo: null }], "Tolto dall'elenco");
    chiudiSheet(true);
  });
  apriSheet();
}

// da quale set/calendario arrivano i pezzi (per ritrovarli in magazzino)
function provenienza(g) {
  const da = new Set();
  for (const f of g.fonti) {
    const a = acquistoDi(f.acquistoId), p = a?.prodotti.find(x => x.id === f.prodottoId); if (!p) continue;
    if (p.daSet) da.add(p.daSet.nome);
    else if (p.apertoDa) { const padre = a.prodotti.find(x => x.id === p.apertoDa); if (padre) da.add(padre.nome); }
  }
  return da.size ? `dentro: ${[...da].join(", ")}` : "";
}
// si può aprire un prodotto unico, non ciò che viene già da un set o da un'apertura
const apribile = (g) => !g.confezione && g.fonti.some(f => { const p = acquistoDi(f.acquistoId)?.prodotti.find(x => x.id === f.prodottoId); return p && !p.daSet && !p.apertoDa; });
function htmlMagazzino() {
  const g = magazzino(acquisti, vendite);
  const valore = somma(g, x => x.costoTot);
  let h = `<div class="big-money c-orange" style="padding:18px"><div style="font-weight:700">Merce in casa</div>
    <div class="v num" style="font-size:36px">${euro(valore)}</div><div style="font-size:14px;opacity:.85">al prezzo che l'hai pagata · ancora da vendere o usare</div></div>`;
  const arrivo = magazzino(acquisti, vendite, { ancheInArrivo: true }).reduce((n, x) => n + (x.confezione ? 0 : x.inArrivo), 0);
  const notaArrivo = arrivo ? `<div class="hint" style="margin:0 4px 12px">${arrivo === 1 ? "1 prodotto è" : arrivo + " prodotti sono"} in arrivo: entrano qui quando segni l'ordine come arrivato.</div>` : "";
  h += notaArrivo;
  // calendari/cofanetti già aperti: non spariscono, si vede cosa resta di ognuno
  const usoAperti = new Map(); for (const v of vendite) for (const r of v.righe || []) if (r.fonte) { const k = `${r.fonte.acquistoId}:${r.fonte.prodottoId}`; usoAperti.set(k, (usoAperti.get(k) || 0) + qtaDi(r)); }
  const aperti = acquisti.filter(a => a.arrivato !== false).flatMap(a => (a.prodotti || []).filter(p => p.aperti).map(p => ({ a, p,
    dentro: a.prodotti.filter(x => x.apertoDa === p.id).map(x => ({ nome: x.nome, resta: qtaDi(x) - (Number(x.tolti) || 0) - (usoAperti.get(`${a.id}:${x.id}`) || 0) })) })));
  const htmlAperti = aperti.length ? `<div class="section"><h2>Aperti</h2><span class="count c-gold">${aperti.length}</span></div>` + aperti.map(({ a, p, dentro }) =>
    `<div class="card b-gold"><h3>${esc(p.nome)}</h3><div class="sub">ordine del ${dataLunga(a.data)} · ${p.aperti === 1 ? "1 aperto" : p.aperti + " aperti"}</div>
      <div class="sub" style="margin-top:6px">${dentro.map(d => `${esc(d.nome)}: ${d.resta > 0 ? `<b>${d.resta}</b> in magazzino` : "venduto"}`).join(" · ")}</div></div>`).join("") : "";
  g.forEach((x, i) => {
    h += `<div class="card b-orange"><div class="row"><div><h3>${x.confezione ? "" : ""}${esc(x.nome)}</h3>
        <div class="sub">${x.confezione ? `ancora ${euro(x.disponibili)} di prodotti dentro` : `costo ${euro(x.costoTot / x.disponibili)} a pezzo`}${x.inArrivo ? " · in arrivo" : ""}</div>
        ${provenienza(x) ? `<div class="sub" style="color:var(--gold)">${esc(provenienza(x))}</div>` : ""}</div>
        <div class="amount num" style="color:var(--orange)">${x.confezione ? "" : `${x.disponibili} pz`}</div></div>
      <div class="actions"><button class="c-blue" data-vendi="${i}">Vendi o usa</button>${x.confezione ? "" : `<button data-togli="${i}">Togli 1</button>`}
</div>
      ${apribile(x) ? `<button class="link link-piccolo" data-apri-mag="${i}">È un calendario o un cofanetto? Aprilo e vendi cosa c'è dentro</button>` : ""}</div>`;
  });
  // gli omaggi che hai da parte stanno in magazzino anche loro (a costo 0)
  const om = giacenzaOmaggi(ordiniPerOmaggi(), movimenti).filter(v => v.giacenza > 0);
  const htmlOm = om.length ? `<div class="section"><h2>Omaggi</h2><span class="count c-gold">${somma(om, v => v.giacenza)}</span></div>
    <div class="hint" style="margin:-4px 4px 10px">Non ti costano nulla: puoi regalarli a una cliente (dal suo ordine, in fondo) o venderli.</div>` +
    om.map(v => `<div class="card b-gold"><div class="row"><div><h3>${esc(v.nome)}</h3><div class="sub">omaggio · costo 0</div></div>
      <div class="amount num" style="color:var(--gold)">${v.giacenza} pz</div></div>
      <div class="actions"><button class="c-gold" data-om-vendi="${esc(v.nome)}">Vendi</button></div></div>`).join("") : "";
  if (!g.length && !om.length) h += `<div class="empty"><div class="e-ico"></div><b>Magazzino vuoto</b><br>Qui finiscono i prodotti arrivati e non ancora dati a nessuno.</div>`;
  return h + htmlOm + htmlAperti;
}

// Quanto guadagneresti vendendo tutta la merce in magazzino al prezzo di vendita che hai segnato
function margineMagazzino() {
  let margine = 0, pezzi = 0, senzaPrezzo = 0;
  for (const g of magazzino(acquisti, vendite)) {
    if (g.confezione) { margine += g.disponibili - g.costoTot; pezzi++; continue; }   // vecchi calendari: resta il valore di vendita
    for (const f of g.fonti) {
      const p = acquistoDi(f.acquistoId)?.prodotti.find(x => x.id === f.prodottoId);
      const prezzo = numIt(p?.prezzo) || Number(p?.valoreSet) || numIt(voceCatalogo(g.nome)?.prezzo);
      if (!prezzo) { senzaPrezzo += Math.round(f.disponibili); continue; }
      margine += (prezzo - f.costoPezzo) * f.disponibili; pezzi += f.disponibili;
    }
  }
  return { margine: Math.round(margine * 100) / 100, pezzi, senzaPrezzo, persi: valoreTolti(acquisti) };
}
// Quanto entrerà vendendo la merce in magazzino: ai tuoi prezzi; quella senza prezzo la conto al costo (prudente)
function incassoMagazzino() {
  let valore = 0, senzaPrezzo = 0;
  for (const g of magazzino(acquisti, vendite)) {
    if (g.confezione) { valore += g.disponibili; continue; }
    for (const f of g.fonti) {
      const p = acquistoDi(f.acquistoId)?.prodotti.find(x => x.id === f.prodottoId);
      const prezzo = numIt(p?.prezzo) || Number(p?.valoreSet) || numIt(voceCatalogo(g.nome)?.prezzo);
      if (prezzo) valore += prezzo * f.disponibili; else { valore += f.costoPezzo * f.disponibili; senzaPrezzo += Math.round(f.disponibili); }
    }
  }
  return { valore: Math.round(valore * 100) / 100, senzaPrezzo };
}

// ---------- Togliere un pezzo dal magazzino ----------
function togliUno(g) {
  const f = [...g.fonti].reverse().find(x => x.disponibili >= 1 && x.arrivato);   // il più recente
  if (!f) return avviso("Non c'è niente da togliere");
  const a = acquistoDi(f.acquistoId), p = a.prodotti.find(x => x.id === f.prodottoId);
  const ilTotaleCambia = !(Number(a.totalePagato) || Number(a.totaleStimato) || a.attesaFattura);
  sheetChiudi = null;
  $("#sheet-body").innerHTML = testataSheet("Togli dal magazzino", false) + `
    <div class="sh-main"><div class="question">Togli 1 × ${esc(g.nome)}</div>
      <p class="q-hint">Viene dall'ordine del ${dataLunga(a.data)}. Perché lo togli?</p>
      <button class="scelta-grande" id="tg-errore"><b>Era un errore: non l'ho comprato</b>
        <span>Lo tolgo anche dall'ordine a Yves Rocher.${ilTotaleCambia ? ` Il totale dell'ordine scende di ${euro(f.costoPezzo)}.` : " Il totale della fattura resta quello: il costo si ridivide sugli altri prodotti."}</span></button>
      <button class="scelta-grande" id="tg-perso"><b>Si è rotto, l'ho perso o l'ho regalato</b>
        <span>Esce dal magazzino; quello che l'avevi pagato (${euro(f.costoPezzo)}) lo segno come perso nel Riepilogo.</span></button>
    </div>`;
  $("#sh-back").addEventListener("click", () => chiudiSheet());
  const scrivi = async (nuovo, msg) => { await scriviConAnnulla([{ ref: refAcquisto(a.id), prima: senzaId(a), dopo: nuovo }], msg); chiudiSheet(true); };
  $("#tg-errore").addEventListener("click", () => {
    const nuovo = structuredClone(senzaId(a)), q = nuovo.prodotti.find(x => x.id === p.id);
    if (qtaDi(q) > 1) q.qta = qtaDi(q) - 1;
    else nuovo.prodotti = nuovo.prodotti.filter(x => x.id !== p.id && x.apertoDa !== p.id);
    if (!nuovo.prodotti.length && !confirm("Era l'unico prodotto dell'ordine: l'ordine resta vuoto. Continuo?")) return;
    scrivi(nuovo, `${g.nome}: tolto 1 dall'ordine`);
  });
  $("#tg-perso").addEventListener("click", () => {
    const nuovo = structuredClone(senzaId(a)), q = nuovo.prodotti.find(x => x.id === p.id);
    q.tolti = (Number(q.tolti) || 0) + 1;
    scrivi(nuovo, `${g.nome}: tolto 1 dal magazzino`);
  });
  apriSheet();
}

// ---------- Aprire un calendario/cofanetto che è in magazzino come prodotto unico ----------
function apriContenuto(g) {
  const fonti = g.fonti.filter(f => f.disponibili > 0.004 && f.arrivato);
  const max = Math.floor(somma(fonti, f => f.disponibili)), costoUno = g.disponibili ? g.costoTot / g.disponibili : 0;
  if (!max) return avviso("Non c'è niente da aprire");
  const vs = voceSet(g.nome);
  const comps = (vs?.componenti || []).map(c => ({ nome: c.nome, pezzi: c.pezzi || 1, valore: c.valore ?? "" }));
  while (comps.length < 3) comps.push({ nome: "", pezzi: 1, valore: "" });
  let quanti = 1;
  sheetChiudi = () => !comps.some(c => String(c.nome).trim()) || confirm("Uscire senza aprire?");
  const leggi = () => {
    $$("[data-cn]").forEach(i => { comps[+i.dataset.cn].nome = i.value; });
    $$("[data-cp]").forEach(i => { comps[+i.dataset.cp].pezzi = i.value; });
    $$("[data-cv]").forEach(i => { comps[+i.dataset.cv].valore = i.value; });
  };
  const conto = () => {
    leggi();
    const validi = comps.filter(c => String(c.nome).trim()), tot = somma(validi, c => numIt(c.valore) * Math.max(1, parseInt(c.pezzi) || 1));
    const g2 = Math.round((tot - costoUno) * 100) / 100;
    $("#ct-tot").textContent = euro(tot);
    $("#ct-sub").innerHTML = `${esc(g.nome)} ti è costato ${euro(costoUno)} · guadagno se vendi tutto <b>${euro(g2)}</b>`;
    validi.forEach(c => { const i = comps.indexOf(c), el = $(`[data-cc="${i}"]`), v = numIt(c.valore);
      if (el) el.textContent = tot > 0 && v ? `costa ~${euro(costoUno * v / tot)}` : ""; });
  };
  const disegna = () => {
    $("#sheet-body").innerHTML = testataSheet("Apri", false) + `
      <div class="sh-main"><div class="question">Apri ${esc(g.nome)}</div>
        <p class="q-hint">Scrivi cosa c'è dentro e a quanto venderai ogni prodotto. Il costo (${euro(costoUno)}) lo divido tra i prodotti in base al prezzo: poi li trovi in magazzino uno per uno e li vendi come gli altri.</p>
        ${max > 1 ? `<div class="yesno"><div class="yn-q">Quanti ne apri?</div><div class="stepper"><button data-cq="-1">−</button><b>${quanti}</b><button data-cq="1">＋</button></div>
          <div class="hint">Ne hai ${max} in magazzino: quelli che non apri restano interi.</div></div>` : ""}
        <div class="yesno"><div class="set-righe set-righe-testa"><span>Cosa c'è dentro (uno)</span><span>Pezzi</span><span>Vendi a €</span></div>
          ${comps.map((c, j) => `<div class="set-righe" style="margin-top:6px"><input data-cn="${j}" list="dl-prodotti" value="${esc(c.nome)}" placeholder="Prodotto" autocomplete="off">
            <input data-cp="${j}" inputmode="numeric" value="${esc(c.pezzi || 1)}" aria-label="Pezzi"><input data-cv="${j}" inputmode="decimal" value="${esc(inIt(c.valore))}" placeholder="€"></div>
            <div class="hint" data-cc="${j}" style="margin:2px 0 0;text-align:right"></div>`).join("")}
          <button class="link" id="ct-riga" style="margin-top:6px">+ Altro prodotto</button></div>
        <div class="result c-green"><div class="r-lbl">Se vendi tutto incassi</div><div class="r-val num" id="ct-tot"></div><div class="r-sub" id="ct-sub"></div></div>
      </div>
      <div class="sh-foot"><button class="big primary" id="ct-ok">Apri e metti in magazzino</button></div>`;
    $("#sh-back").addEventListener("click", () => chiudiSheet());
    $$("[data-cq]").forEach(b => b.addEventListener("click", () => { leggi(); quanti = Math.min(max, Math.max(1, quanti + Number(b.dataset.cq))); disegna(); }));
    $("#ct-riga").addEventListener("click", () => { leggi(); comps.push({ nome: "", pezzi: 1, valore: "" }); disegna(); $$("[data-cn]").at(-1)?.focus(); });
    $$("[data-cn]").forEach(i => i.addEventListener("change", () => { const v = $(`[data-cv="${i.dataset.cn}"]`), pr = voceCatalogo(i.value)?.prezzo; if (pr && !v.value) v.value = inIt(pr); conto(); }));
    $$("[data-cp],[data-cv]").forEach(i => i.addEventListener("input", conto));
    $("#ct-ok").addEventListener("click", salva);
    conto();
  };
  async function salva() {
    leggi();
    const validi = comps.filter(c => String(c.nome).trim()).map(c => ({ nome: c.nome.trim(), pezzi: Math.max(1, parseInt(c.pezzi) || 1), valore: numIt(c.valore) }));
    if (!validi.length || somma(validi, c => c.pezzi) < 2) return avviso("Scrivi almeno due prodotti che ci sono dentro");
    if (validi.some(c => !c.valore) && !confirm("Manca il prezzo di vendita di qualche prodotto: per lui il costo non si calcola bene. Apro lo stesso?")) return;
    const mod = []; let resto = quanti;
    for (const f of fonti) {
      if (resto <= 0) break;
      const n = Math.min(resto, Math.floor(f.disponibili)); if (n <= 0) continue;
      const a = acquistoDi(f.acquistoId), nuovo = structuredClone(senzaId(a)), padre = nuovo.prodotti.find(p => p.id === f.prodottoId);
      padre.aperti = (Number(padre.aperti) || 0) + n;
      for (const c of validi) {
        const gia = nuovo.prodotti.find(p => p.apertoDa === padre.id && chiave(p.nome) === chiave(c.nome));
        if (gia) { gia.qta = qtaDi(gia) + c.pezzi * n; gia.pezziSet = c.pezzi; gia.valoreSet = c.valore; }
        else nuovo.prodotti.push({ id: nuovoId(), nome: c.nome, qta: c.pezzi * n, pezziSet: c.pezzi, valoreSet: c.valore, apertoDa: padre.id, costo: 0, tipoAcquisto: "aperto", codice: "" });
      }
      mod.push({ ref: refAcquisto(a.id), prima: senzaId(a), dopo: nuovo }); resto -= n;
    }
    await scriviConAnnulla(mod, `${g.nome} aperto: i prodotti sono in magazzino`);
    // la prossima volta il contenuto è già scritto, e i prezzi diventano quelli proposti quando vendi
    inBackground(setDoc(doc(col("catalogo"), slug("set " + g.nome)), { nome: g.nome, tipo: "set", componenti: validi.map(c => ({ nome: c.nome, valore: c.valore, pezzi: c.pezzi })) }, { merge: true }));
    for (const c of validi) if (c.valore && !voceCatalogo(c.nome)?.prezzo) inBackground(setDoc(doc(col("catalogo"), slug(c.nome)), { nome: c.nome, prezzo: c.valore }, { merge: true }));
    chiudiSheet(true);
  }
  disegna(); apriSheet();
}

// ---------- Scheda ordine a Yves Rocher ----------
function apriAcquisto(a, opz = {}) {
  const acq = a ? structuredClone(a) : { data: oggi(), numeroOrdine: "", note: "", arrivato: false, spedizione: 0, omaggiRicevuti: [], prodotti: [] };
  acq.prodotti ||= []; acq.omaggiRicevuti ||= [];
  acq.prodotti.forEach(p => { p.id ||= nuovoId(); if (p.apertoDa) return; if (p.daSet) { p.tipoAcquisto = "set"; return; }
    p.tipoAcquisto ||= "singolo"; if (p.codice === undefined) p.codice = codiceDi(p.nome, p.tipoAcquisto); p._cod = { [p.tipoAcquisto]: p.codice }; });
  let nuovoSet = null;                  // modulo "Aggiungi un set" aperto
  // "Solo il totale": si scrive quanto si è pagato in tutto e a quanto si vende ogni prodotto; i costi li divido io
  let modoTotale = a ? numIt(a.totalePagato) > 0 || numIt(a.totaleStimato) > 0 || !!a.attesaFattura : true;
  acq.totalePagato = a && numIt(a.totalePagato) ? a.totalePagato : "";
  acq.scontoStima = scontoDi(acq);       // sconto usato per stimare la fattura finché non arriva (di solito 20–30%)
  const prezzoCollegato = (pid) => { if (!a) return null; for (const v of vendite) for (const r of v.righe || [])
    if (r.fonte?.acquistoId === a.id && r.fonte.prodottoId === pid && !isMia(v) && numIt(r.prezzo)) return numIt(r.prezzo); return null; };
  acq.prodotti.forEach(p => { if (!p.daSet && !p.apertoDa && (p.prezzo === undefined || p.prezzo === null))
    p.prezzo = prezzoCollegato(p.id) ?? voceCatalogo(p.nome)?.prezzo ?? ""; });
  const perChi = new Map();             // prodotto → cliente (o "Per me") a cui va il resto non ancora assegnato
  const pseudoProdotti = () => acq.prodotti.map(p => ({ id: p.id, qta: qtaDi(p), prezzo: numIt(p.prezzo), valoreSet: Number(p.valoreSet) || 0, confezione: p.confezione, regalo: !!p.regalo, apertoDa: p.apertoDa, costoFisso: p.costoFisso }));
  const contenutoDi = (pid) => acq.prodotti.filter(x => x.apertoDa === pid);
  const stimaFattura = () => ({ totale: stimaDaSconto(pseudoProdotti(), numIt(acq.scontoStima)), valore: valoreOrdine(pseudoProdotti()) });
  const totaleUsato = () => numIt(acq.totalePagato) || stimaFattura().totale;   // senza fattura uso la stima
  const stime = () => costiDaTotale({ totalePagato: totaleUsato(), prodotti: pseudoProdotti() });
  let regaloNuovo = false;              // il prossimo prodotto aggiunto è un regalo di Yves Rocher
  const valorePezzo = (p) => p.daSet ? (Number(p.valoreSet) || 0) : numIt(p.prezzo);
  const setsIn = () => { const m = new Map(); acq.prodotti.forEach((p, i) => { if (!p.daSet) return;
    if (!m.has(p.daSet.id)) m.set(p.daSet.id, { info: p.daSet, comps: [] }); m.get(p.daSet.id).comps.push({ p, i }); }); return [...m.values()]; };
  const compsDi = (sid) => acq.prodotti.filter(p => p.daSet?.id === sid);
  // il costo del set si divide tra i prodotti in proporzione al prezzo di catalogo
  // costo a pezzo = costo del set × (prezzo di vendita del pezzo ÷ valore di vendita di tutto il set)
  const pezziDi = (p) => Math.max(1, Number(p.pezziSet) || 1);
  const nSetDi = (comps) => Math.max(1, Math.round(qtaDi(comps[0]) / pezziDi(comps[0])));
  const valoreSetTot = (comps) => somma(comps, p => (Number(p.valoreSet) || 0) * pezziDi(p));
  const ricalcolaSet = (sid) => { const comps = compsDi(sid), tot = valoreSetTot(comps), cs = numIt(comps[0]?.daSet.costoSet), pezzi = somma(comps, pezziDi);
    comps.forEach(p => { p.costo = Math.round((tot > 0 ? cs * (Number(p.valoreSet) || 0) / tot : cs / pezzi) * 10000) / 10000; }); };
  const nuovoIdAcq = a?.id || nuovoId();
  let tipoNuovo = "singolo";
  let modificato = false;
  const segna = () => { modificato = true; };
  sheetChiudi = () => !modificato || confirm("Uscire senza salvare? Le modifiche andranno perse.");
  eliminaCorrente = a ? () => elimina() : null;
  const collegamenti = [];              // richieste collegate in questa sessione: { venditaId, rigaId, prodottoId }
  const scollegati = new Set();         // prodotti rimossi che erano già assegnati
  const richiesteTutte = () => vendite.flatMap(v => (v.righe || []).filter(rigaDaOrdinare).map(r => ({ v, r, k: `${v.id}:${r.id}` })))
    .filter(x => !collegamenti.some(c => c.venditaId === x.v.id && c.rigaId === x.r.id));
  const scelte = new Set(opz.richieste ? richiesteTutte().map(x => x.k) : []);
  let nuovaConf = false;
  if (opz.richieste) aggiungiRichieste();

  const assegnatiA = (pid) => {
    const nomi = [];
    if (a) for (const v of vendite) for (const r of v.righe || []) if (r.fonte && r.fonte.acquistoId === a.id && r.fonte.prodottoId === pid && !scollegati.has(pid)) nomi.push({ v, qta: qtaDi(r) });
    for (const c of collegamenti) if (c.prodottoId === pid) { const v = vendite.find(x => x.id === c.venditaId); const r = v?.righe.find(x => x.id === c.rigaId); if (v && r) nomi.push({ v, qta: qtaDi(r) }); }
    return nomi;
  };

  function aggiungiRichieste() {
    for (const x of richiesteTutte().filter(x => scelte.has(x.k))) {
      let p = acq.prodotti.find(p => p._daRichieste && chiave(p.nome) === chiave(x.r.nome));
      if (p) p.qta = qtaDi(p) + qtaDi(x.r);
      else { p = { id: nuovoId(), nome: x.r.nome, qta: qtaDi(x.r), costo: costoDi(x.r.nome, "singolo"), tipoAcquisto: "singolo", codice: normCodice(x.r.codice) || codiceDi(x.r.nome, "singolo"), _daRichieste: true,
        prezzo: numIt(x.r.prezzo) || voceCatalogo(x.r.nome)?.prezzo || "" }; acq.prodotti.push(p); }
      collegamenti.push({ venditaId: x.v.id, rigaId: x.r.id, prodottoId: p.id });
    }
    scelte.clear(); segna();
  }

  function htmlPerChi(p, compatto) {
    const gia = somma(assegnatiA(p.id), x => x.qta), resto = qtaDi(p) - gia;
    if (resto <= 0) return "";
    const sel = perChi.get(p.id) || "";
    const opzioni = [...clienti].sort((x, y) => x.nome.localeCompare(y.nome, "it"))
      .map(c => `<option value="${c.id}" ${sel === c.id ? "selected" : ""}>${esc(c.nome)}</option>`).join("");
    return `<div class="per-chi-sel ${compatto ? "compatto" : ""}"><span>${gia ? `Gli altri ${resto}` : resto > 1 ? "Per chi sono" : "Per chi è"}</span>
      <select data-pchi="${p.id}"><option value="">Magazzino (da vendere)</option><option value="${IO}" ${sel === IO ? "selected" : ""}>Per me</option>
        ${opzioni ? `<optgroup label="Clienti">${opzioni}</optgroup>` : ""}</select></div>`;
  }
  const htmlStima = (p) => modoTotale ? `<span class="stima" data-stima="${p.id}"></span>` : "";

  function htmlSets() {
    return setsIn().map(({ info: d, comps }) => { const q = nSetDi(comps.map(x => x.p)), tot = valoreSetTot(comps.map(x => x.p)), cs = numIt(d.costoSet);
      return `<div class="card prod-card set-card">
      <div class="row"><b><span class="tag-set">Set</span>${esc(d.nome)}</b><button class="x" data-xset="${d.id}" aria-label="Togli il set">×</button></div>
      <div class="prod-grid">
        <div><label>Quanti</label><div class="stepper"><button data-sq="${d.id}" data-d="-1">−</button><b>${q}</b><button data-sq="${d.id}" data-d="1">＋</button></div></div>
        ${modoTotale ? `<div class="hint" style="align-self:end;margin:0">Il costo viene dal totale dell'ordine</div>` : `<div><label>Lo paghi (uno)</label><input class="costo-in" data-scosto="${d.id}" inputmode="decimal" value="${esc(inIt(d.costoSet))}" placeholder="€"></div>`}</div>
      <div class="cod-row"><input class="cod-in" data-scod="${d.id}" value="${esc(d.codice || "")}" placeholder="Codice del set" autocomplete="off" autocapitalize="characters" spellcheck="false"></div>
      <div class="set-comp"><div class="set-riga set-testa"><span>Dentro</span><span>costa · vendi a</span></div>
        ${comps.map(({ p }) => { const per = assegnatiA(p.id); return `<div class="set-riga"><span>${pezziDi(p) > 1 ? `<b>${pezziDi(p)}×</b> ` : ""}${esc(p.nome)}
          ${per.length ? `<span class="per-chi"> → ${per.map(x => esc(nomeVendita(x.v))).join(", ")}</span>` : ""}</span>
        <span class="num"><span class="muted" data-scosto-di="${p.id}">${modoTotale ? "" : euro(numIt(p.costo))}</span> · ${p.valoreSet ? euro(p.valoreSet) : "<span class='muted'>—</span>"}</span></div>
        ${htmlPerChi(p, true)}`; }).join("")}</div>
      ${tot && !modoTotale ? `<div class="set-conto"><span>Se vendi tutto incassi <b>${euro(tot)}</b></span><span data-sguad="${d.id}" style="color:${tot - cs >= 0 ? "var(--green)" : "var(--red)"}">guadagno ${euro(Math.round((tot - cs) * 100) / 100)}</span></div>` : ""}
      <div class="hint">Il costo lo divido tra i prodotti in base al loro prezzo di vendita: chi vale di più costa di più.</div></div>`; }).join("");
  }
  function htmlNuovoSet() {
    const n = nuovoSet;
    return `<div class="add-box set-form">
      <div class="gift-sub" style="margin:0">Set, calendario o cofanetto</div>
      <div class="hint" style="margin:0">${modoTotale ? "Scrivi cosa c'è dentro e a quanto venderai ogni prodotto: il costo lo ricavo dal totale dell'ordine." : "Scrivi quanto lo paghi e cosa c'è dentro, con il prezzo a cui venderai ogni prodotto. Il costo di ogni prodotto lo calcolo io."}</div>
      <input id="ns-nome" list="dl-set" placeholder="Nome (es. Calendario dell'Avvento 2026)" value="${esc(n.nome)}" autocomplete="off">
      <div class="grid2"><input id="ns-cod" class="cod-in" placeholder="Codice" value="${esc(n.codice)}" autocapitalize="characters" spellcheck="false" autocomplete="off">
        ${modoTotale ? `<input id="ns-costo" type="hidden" value="">` : `<input id="ns-costo" inputmode="decimal" placeholder="Lo paghi € (uno)" value="${esc(inIt(n.costo))}">`}</div>
      <div class="two-col"><span class="hint" style="margin:0;align-self:center">Quanti ne compri?</span><input id="ns-qta" inputmode="numeric" value="${esc(n.qta)}"></div>
      <div class="set-righe set-righe-testa"><span>Prodotto dentro</span><span>Pezzi</span><span>Vendi a €</span></div>
      ${n.comps.map((c, j) => `<div class="set-righe"><input data-ncn="${j}" list="dl-prodotti" placeholder="Prodotto" value="${esc(c.nome)}" autocomplete="off">
        <input data-ncp="${j}" inputmode="numeric" value="${esc(c.pezzi || 1)}" aria-label="Pezzi">
        <input data-ncv="${j}" inputmode="decimal" placeholder="€" value="${esc(inIt(c.valore))}"></div>`).join("")}
      <button class="link" id="ns-riga" style="justify-self:start">+ Altro prodotto</button>
      <div class="yn-b"><button id="ns-annulla">Annulla</button><button class="primary" id="ns-ok">Aggiungi</button></div></div>`;
  }
  const leggiNuovoSet = () => {
    if (!nuovoSet || !$("#ns-nome")) return;
    nuovoSet.nome = $("#ns-nome").value; nuovoSet.codice = $("#ns-cod").value; nuovoSet.costo = $("#ns-costo").value; nuovoSet.qta = $("#ns-qta").value;
    $$("[data-ncn]").forEach(i => { nuovoSet.comps[+i.dataset.ncn].nome = i.value; });
    $$("[data-ncv]").forEach(i => { nuovoSet.comps[+i.dataset.ncv].valore = i.value; });
    $$("[data-ncp]").forEach(i => { nuovoSet.comps[+i.dataset.ncp].pezzi = i.value; });
  };
  const setDaCatalogo = (v, qta = 1) => ({ nome: v.nome, codice: v.codiceSet || "", costo: v.costoSet ?? "", qta,
    comps: (v.componenti || []).map(c => ({ nome: c.nome, valore: c.valore ?? "", pezzi: c.pezzi || 1 })).concat([{ nome: "", valore: "", pezzi: 1 }]).slice(0, Math.max(2, (v.componenti || []).length)) });
  function aggiungiSet(n) {
    const comps = n.comps.filter(c => String(c.nome).trim());
    if (!String(n.nome).trim()) { avviso("Scrivi il nome del set"); return false; }
    if (comps.length < 2 && !(comps.length === 1 && (parseInt(comps[0].pezzi) || 1) > 1)) { avviso("Scrivi almeno due prodotti che ci sono dentro"); return false; }
    const info = { id: nuovoId(), nome: n.nome.trim(), codice: normCodice(n.codice), costoSet: numIt(n.costo) };
    const qta = Math.max(1, parseInt(n.qta) || 1);
    for (const c of comps) { const pezzi = Math.max(1, parseInt(c.pezzi) || 1);
      acq.prodotti.push({ id: nuovoId(), nome: c.nome.trim(), qta: qta * pezzi, pezziSet: pezzi, costo: 0, tipoAcquisto: "set", codice: "",
        valoreSet: numIt(c.valore) || numIt(voceCatalogo(c.nome)?.prezzo) || 0, daSet: { ...info } }); }
    if (comps.some(c => !numIt(c.valore) && !numIt(voceCatalogo(c.nome)?.prezzo))) setTimeout(() => avviso("Manca il prezzo di vendita di qualche prodotto: senza, il costo non si divide bene"), 2600);
    ricalcolaSet(info.id); segna();
    if (!info.costoSet && !modoTotale) setTimeout(() => avviso("Ricordati di scrivere il costo del set"), 200);
    return true;
  }

  const disegna = () => mantieniScroll(() => {
    leggiNuovoSet();
    const richieste = richiesteTutte();
    const totale = totaleAcquisto({ ...acq, totalePagato: 0, totaleStimato: 0, prodotti: acq.prodotti.map(p => ({ ...p, costo: numIt(p.costo) })), spedizione: numIt(acq.spedizione) });
    $("#sheet-body").innerHTML = testataSheet(a ? `Ordine del ${dataLunga(a.data)}` : "Ordine a Yves Rocher", false, 0, true) + `
      <div class="sh-main">
        <div class="question">${a ? "Ordine a Yves Rocher" : "Nuovo ordine a Yves Rocher"}</div>
        <div class="yesno"><div class="grid2">
          <div><label style="margin-top:0">Data</label><input type="date" id="a-data" value="${esc(acq.data)}"></div>
          <div><label style="margin-top:0">N° ordine</label><input id="a-num" value="${esc(acq.numeroOrdine)}" placeholder="Es. 1234567" autocomplete="off"></div></div></div>

        <div class="yesno"><div class="yn-q">Quanto hai pagato?</div>
          <div class="mini-seg seg-modo"><button data-modo="tot" class="${modoTotale ? "on" : ""}">Solo il totale</button><button data-modo="pezzo" class="${modoTotale ? "" : "on"}">Prodotto per prodotto</button></div>
          ${modoTotale ? `<label style="margin-top:0">Totale della fattura (spedizione compresa)</label><input id="a-totpag" class="totale-in" inputmode="decimal" value="${esc(inIt(acq.totalePagato))}" placeholder="Fattura non ancora arrivata">
            <div class="sconto-riga ${numIt(acq.totalePagato) ? "hidden" : ""}"><span>Fattura non ancora arrivata: la stimo con lo sconto del</span>
              <input id="a-sconto" inputmode="decimal" value="${esc(inIt(acq.scontoStima))}" aria-label="Sconto stimato"><span>%</span></div>
            <div class="hint">Per ogni prodotto scrivi il prezzo di vendita, come nell'ordine. Quando arriva la fattura, scrivi il totale vero qui sopra: la stima viene sostituita e i conti si sistemano.</div>`
          : `<div class="hint">Scrivi il costo di ogni prodotto: il totale lo calcolo io.</div>`}</div>

        ${richieste.length ? `<div class="yesno richieste"><div class="yn-q">Richieste delle clienti da ordinare</div>
          <div class="hint" style="margin:-4px 0 10px">Tocca quelle che stai ordinando adesso.</div>
          ${richieste.map(x => `<button class="spunta ${scelte.has(x.k) ? "on" : ""}" data-ric-k="${x.k}"><span class="box">${scelte.has(x.k) ? "✓" : ""}</span>
            <span><b>${esc(nomeVendita(x.v))}</b> · ${esc(nomeArt(x.r))}</span></button>`).join("")}
          <div class="yn-b" style="margin-top:10px"><button id="ric-tutte">Seleziona tutte</button>
            <button class="primary" id="ric-agg" ${scelte.size ? "" : "disabled style='opacity:.4'"}>＋ Aggiungi ${scelte.size || ""}</button></div></div>` : ""}

        <div class="row" style="margin-top:20px"><div class="gift-sub" style="margin:0">Prodotti comprati</div>
          ${acq.prodotti.length ? `<button class="pill c-blue" id="copia-codici">Copia codici</button>` : ""}</div>
        ${htmlSets()}
        ${acq.prodotti.map((p, i) => { if (p.daSet || p.apertoDa) return ""; const per = assegnatiA(p.id); return `<div class="card prod-card">
          <div class="row"><b>${p.regalo ? `<span class="tag-set tag-regalo">Regalo</span>` : ""}${esc(p.nome)}</b><button class="x" data-xp="${i}" aria-label="Togli">×</button></div>
          ${per.length ? `<div class="per-chi">→ ${per.map(x => `${esc(nomeVendita(x.v))}${x.qta > 1 ? ` (${x.qta})` : ""}`).join(", ")}</div>` : ""}
          <div class="prod-grid">
            <div><label>Quanti</label><div class="stepper"><button data-pq="${i}" data-d="-1">−</button><b>${qtaDi(p)}</b><button data-pq="${i}" data-d="1">＋</button></div></div>
            ${p.regalo
              ? `<div><label>Lo vendi a (uno)</label><input class="costo-in" data-pp="${i}" inputmode="decimal" value="${esc(inIt(p.prezzo))}" placeholder="€"></div>`
              : modoTotale && !p.confezione
              ? `<div><label>Lo vendi a (uno)</label><input class="costo-in" data-pp="${i}" inputmode="decimal" value="${esc(inIt(p.prezzo))}" placeholder="€"></div>`
              : `<div><label>Costo ${p.confezione ? "confezione" : "a pezzo"}</label><input class="costo-in" data-pc="${i}" inputmode="decimal" value="${esc(inIt(p.costo))}" placeholder="€"></div>`}
          </div>
          ${p.regalo ? `<span class="stima">Regalo di Yves Rocher: non ti costa nulla, quello che incassi è tutto guadagno.</span>`
            : p.costoFisso !== undefined && p.costoFisso !== null ? `<span class="stima">Rimesso in magazzino da un ordine di una cliente: ti è costato ${euro(p.costoFisso)} l'uno (già nelle spese).</span>` : htmlStima(p)}
          <button class="link link-piccolo" data-preg="${i}">${p.regalo ? "Non è un regalo" : "È un regalo di Yves Rocher"}</button>
          ${p.confezione ? `<label>Valore a catalogo dei prodotti dentro (una confezione)</label><input data-pv="${i}" inputmode="decimal" value="${esc(inIt(p.confezione.valore))}" placeholder="€">` : ""}
          <div class="cod-row">
            ${p.confezione ? "" : `<div class="mini-seg"><button data-ptipo="${i}" data-t="singolo" class="${p.tipoAcquisto !== "bundle" ? "on" : ""}">Singolo</button><button data-ptipo="${i}" data-t="bundle" class="${p.tipoAcquisto === "bundle" ? "on" : ""}">Bundle</button></div>`}
            <input class="cod-in" data-pcod="${i}" value="${esc(p.codice || "")}" placeholder="Codice" autocomplete="off" autocapitalize="characters" spellcheck="false">
          </div>
          ${p.tipoAcquisto === "bundle" && pezziBundleDi(p.nome) ? `<div class="hint" style="margin:4px 0 0">1 bundle = ${pezziBundleDi(p.nome)} pezzi${qtaDi(p) % pezziBundleDi(p.nome) ? "" : ` · stai ordinando ${qtaDi(p) / pezziBundleDi(p.nome)} bundle`}</div>` : ""}
          ${p.aperti ? `<div class="stima">${p.aperti === 1 ? "1 aperto" : p.aperti + " aperti"}: dentro ${esc(contenutoDi(p.id).map(x => `${qtaDi(x)}× ${x.nome}`).join(", "))}</div>` : ""}
          ${htmlPerChi(p)}
        </div>`; }).join("")}${acq.prodotti.length ? "" : `<div class="hint" style="margin:0 0 10px">Nessun prodotto: aggiungili qui sotto.</div>`}

        <div class="add-box">
          <input id="np-nome" list="dl-prodotti" placeholder="Nome del prodotto o codice" autocomplete="off">
          <div class="cod-row" style="margin:0">
            <div class="mini-seg"><button data-ntipo-acq="singolo" class="${tipoNuovo === "singolo" ? "on" : ""}">Singolo</button><button data-ntipo-acq="bundle" class="${tipoNuovo === "bundle" ? "on" : ""}">Bundle</button></div>
            <input class="cod-in" id="np-cod" placeholder="Codice" autocomplete="off" autocapitalize="characters" spellcheck="false"></div>
          <div class="three"><input id="np-costo" inputmode="decimal" placeholder="${modoTotale || regaloNuovo ? "Lo vendi a €" : "Costo €"}"><input id="np-qta" inputmode="numeric" value="1" aria-label="Quanti">
            <button class="c-orange" id="np-add">＋</button></div>
          <button class="chip ${regaloNuovo ? "sel" : ""}" id="np-regalo" style="justify-self:start">${regaloNuovo ? "✓ " : ""}È un regalo di Yves Rocher (da rivendere)</button>
          <button class="set-apri" id="np-set"><span class="tag-set">Set</span> Set, calendario o cofanetto <span class="muted">›</span></button>
          ${nuovaConf ? `<input id="np-valore" inputmode="decimal" placeholder="Valore a catalogo dei prodotti dentro €"><div class="hint" style="margin:0">Poi venderai i prodotti uno per uno: il costo lo calcolo io.</div>` : ""}
        </div>
        ${nuovoSet ? htmlNuovoSet() : ""}

        ${modoTotale ? `<div class="result c-orange"><div class="r-lbl">Se vendi tutto</div><div class="r-val num" id="a-tot"></div><div class="r-sub" id="a-tot-sub"></div></div>`
        : `<div class="yesno" style="margin-top:16px"><label style="margin-top:0">Spese di spedizione o altro (facoltativo)</label>
          <input id="a-sped" inputmode="decimal" value="${esc(inIt(acq.spedizione || ""))}" placeholder="0,00 €">
          <div class="hint">Le divido sui prodotti, così il guadagno è giusto.</div></div>

        <div class="result c-orange"><div class="r-lbl">Totale pagato a Yves Rocher</div><div class="r-val num" id="a-tot">${euro(totale)}</div></div>`}

        <div class="yesno"><div class="yn-q">È arrivato?</div><div class="yn-b">
          <button data-arr="1" class="${acq.arrivato !== false ? "on-yes" : ""}">Sì</button>
          <button data-arr="0" class="${acq.arrivato === false ? "on-no" : ""}">Non ancora</button></div></div>

        <div class="yesno gift-box"><div class="yn-q">Omaggi arrivati con l'ordine</div>
          ${acq.omaggiNote ? `<div class="hint" style="margin:0 0 8px">Dal vecchio file: ${esc(acq.omaggiNote)}</div>` : ""}
          ${editorOmaggi(acq.omaggiRicevuti, "oa", giacenzaOmaggi(ordiniPerOmaggi(), movimenti).map(v => ({ nome: v.nome })), "Es. campioncini")}</div>

        <label>Note</label><textarea id="a-note" placeholder="Es. promozione, codice sconto…">${esc(acq.note)}</textarea>
        ${a ? `<button class="danger" id="a-del" style="width:100%;margin-top:12px">Elimina questo ordine</button>` : ""}
      </div>
      <div class="sh-foot"><button class="big primary" id="a-salva">✓ Salva</button></div>`;
    collega(); aggiornaStime();
  });

  const aggiornaTotale = () => {
    if (modoTotale) return aggiornaStime();
    const t = totaleAcquisto({ ...acq, totalePagato: 0, totaleStimato: 0, prodotti: acq.prodotti.map(p => ({ ...p, costo: numIt(p.costo) })), spedizione: numIt(acq.spedizione) });
    $("#a-tot").textContent = euro(t);
  };
  function aggiornaStime() {
    if (!modoTotale) return;
    const st = stime(), T = totaleUsato(), stimato = !numIt(acq.totalePagato), sf = stimaFattura();
    const vivi = acq.prodotti.filter(p => !p.apertoDa && (p.costoFisso === undefined || p.costoFisso === null));
    const incasso = somma(vivi, p => valorePezzo(p) * qtaDi(p)), senzaPrezzo = vivi.filter(p => !valorePezzo(p)).length;
    for (const p of acq.prodotti) {
      if (p.regalo || p.apertoDa || (p.costoFisso !== undefined && p.costoFisso !== null)) continue;
      const el = $(`[data-stima="${p.id}"]`), c = st.get(p.id) || 0;
      if (el) el.innerHTML = !T ? "Scrivi a quanto lo vendi" : !valorePezzo(p) ? "Scrivi a quanto lo vendi" :
        `${stimato ? "stima: " : ""}ti costa circa <b>${euro(c)}</b> l'uno · guadagni <b style="color:${valorePezzo(p) - c >= 0 ? "var(--green)" : "var(--red)"}">${euro(Math.round((valorePezzo(p) - c) * 100) / 100)}</b>`;
      const sc = $(`[data-scosto-di="${p.id}"]`); if (sc) sc.textContent = T && valorePezzo(p) ? `~${euro(c)}` : "";
    }
    const tot = $("#a-tot"), sub = $("#a-tot-sub"); if (!tot) return;
    tot.textContent = euro(Math.round(incasso * 100) / 100);
    const g = Math.round((incasso - T) * 100) / 100;
    $(".sconto-riga")?.classList.toggle("hidden", !stimato);
    sub.innerHTML = !T ? "Aggiungi i prodotti con il prezzo di vendita" : `${stimato ? `fattura <b>stimata</b> ${euro(T)} (${euro(sf.valore)} − ${inIt(numIt(acq.scontoStima))}%)` : `pagato ${euro(T)}`} · guadagno previsto <b>${euro(g)}</b>${senzaPrezzo ? ` · ${plurale(senzaPrezzo, "prodotto", "prodotti")} senza prezzo` : ""}`;
  }

  function collega() {
    $("#sh-back").addEventListener("click", () => chiudiSheet());
    $("#a-data").addEventListener("change", e => { acq.data = e.target.value; segna(); });
    $("#a-num").addEventListener("input", e => { acq.numeroOrdine = e.target.value; segna(); });
    $("#a-note").addEventListener("input", e => { acq.note = e.target.value; segna(); });
    $("#a-sped")?.addEventListener("input", e => { acq.spedizione = e.target.value; segna(); aggiornaTotale(); });
    $("#a-totpag")?.addEventListener("input", e => { acq.totalePagato = e.target.value; segna(); aggiornaStime(); });
    $("#a-sconto")?.addEventListener("input", e => { acq.scontoStima = e.target.value; segna(); aggiornaStime(); });
    $$("[data-preg]").forEach(b => b.addEventListener("click", () => { const p = acq.prodotti[+b.dataset.preg];
      p.regalo = !p.regalo; if (p.regalo) { if (!numIt(p.prezzo)) p.prezzo = voceCatalogo(p.nome)?.prezzo ?? ""; p.costo = 0; } segna(); disegna(); }));
    $("#np-regalo")?.addEventListener("click", () => { const salva = { n: nomeIn.value, c: costoIn.value, q: $("#np-qta").value, k: codIn.value };
      regaloNuovo = !regaloNuovo; disegna(); $("#np-nome").value = salva.n; $("#np-costo").value = salva.c; $("#np-qta").value = salva.q; $("#np-cod").value = salva.k; });
    $$("[data-pp]").forEach(i => i.addEventListener("input", () => { acq.prodotti[+i.dataset.pp].prezzo = i.value; segna(); aggiornaStime(); }));
    $$("[data-pchi]").forEach(sl => sl.addEventListener("change", () => { sl.value ? perChi.set(sl.dataset.pchi, sl.value) : perChi.delete(sl.dataset.pchi); segna(); }));
    $$("[data-modo]").forEach(b => b.addEventListener("click", () => {
      const vuole = b.dataset.modo === "tot"; if (vuole === modoTotale) return;
      if (vuole) { acq.prodotti.forEach(p => { if (!p.daSet && !numIt(p.prezzo)) p.prezzo = prezzoCollegato(p.id) ?? voceCatalogo(p.nome)?.prezzo ?? ""; });
        if (!numIt(acq.totalePagato)) { const t = totaleAcquisto({ ...acq, totalePagato: 0, totaleStimato: 0, prodotti: acq.prodotti.map(p => ({ ...p, costo: numIt(p.costo) })), spedizione: numIt(acq.spedizione) }); if (t) acq.totalePagato = t; } }
      else { const st = stime(); acq.prodotti.forEach(p => { if (!numIt(p.costo) && !p.regalo) p.costo = Math.round((st.get(p.id) || 0) * 100) / 100; }); acq.spedizione = 0; acq.totaleStimato = null; }
      modoTotale = vuole; segna(); disegna();
    }));
    $$("[data-ric-k]").forEach(b => b.addEventListener("click", () => { scelte.has(b.dataset.ricK) ? scelte.delete(b.dataset.ricK) : scelte.add(b.dataset.ricK); disegna(); }));
    $("#ric-tutte")?.addEventListener("click", () => { richiesteTutte().forEach(x => scelte.add(x.k)); disegna(); });
    $("#ric-agg")?.addEventListener("click", () => { if (!scelte.size) return; aggiungiRichieste(); disegna(); avviso("Aggiunte: scrivi quanto le hai pagate"); });
    $$("[data-pc]").forEach(i => i.addEventListener("input", () => { acq.prodotti[+i.dataset.pc].costo = i.value; segna(); aggiornaTotale(); }));
    $$("[data-pv]").forEach(i => i.addEventListener("input", () => { acq.prodotti[+i.dataset.pv].confezione.valore = numIt(i.value); segna(); }));
    $$("[data-pcod]").forEach(i => i.addEventListener("input", () => { const p = acq.prodotti[+i.dataset.pcod]; p.codice = normCodice(i.value); (p._cod ||= {})[p.tipoAcquisto] = p.codice; segna(); }));
    $$("[data-ptipo]").forEach(b => b.addEventListener("click", () => {
      const p = acq.prodotti[+b.dataset.ptipo]; if (p.tipoAcquisto === b.dataset.t) return;
      p._cod ||= {}; p._cod[p.tipoAcquisto] = p.codice;          // tengo da parte il codice dell'altro tipo
      const costoAuto = !numIt(p.costo) || numIt(p.costo) === numIt(costoDi(p.nome, p.tipoAcquisto));
      p.tipoAcquisto = b.dataset.t;
      p.codice = p._cod[p.tipoAcquisto] || codiceDi(p.nome, p.tipoAcquisto) || "";
      if (costoAuto && costoDi(p.nome, p.tipoAcquisto) !== "") p.costo = costoDi(p.nome, p.tipoAcquisto);
      const pb = pezziBundleDi(p.nome);
      if (p.tipoAcquisto === "bundle" && pb && qtaDi(p) < pb) p.qta = pb;
      segna(); disegna();
      if (!p.codice) avviso(`Scrivi il codice ${p.tipoAcquisto === "bundle" ? "bundle" : "singolo"}: la prossima volta lo ricordo io`);
    }));
    $("#copia-codici")?.addEventListener("click", copiaCodici);
    // set già nell'ordine
    $$("[data-sq]").forEach(b => b.addEventListener("click", () => {
      const comps = compsDi(b.dataset.sq), nuova = nSetDi(comps) + Number(b.dataset.d);
      if (nuova < 1) return;
      if (comps.some(p => somma(assegnatiA(p.id), x => x.qta) > nuova * pezziDi(p))) return avviso("Hai già assegnato alle clienti più pezzi di quelli che resterebbero");
      comps.forEach(p => { p.qta = nuova * pezziDi(p); }); segna(); disegna();
    }));
    $$("[data-scosto]").forEach(i => i.addEventListener("input", () => {
      const sid = i.dataset.scosto; compsDi(sid).forEach(p => { p.daSet.costoSet = i.value; }); ricalcolaSet(sid); segna(); aggiornaTotale();
      compsDi(sid).forEach(p => { const el = $(`[data-scosto-di="${p.id}"]`); if (el) el.textContent = euro(numIt(p.costo)); });
      const g = $(`[data-sguad="${sid}"]`), tot = valoreSetTot(compsDi(sid)), d = tot - numIt(i.value);
      if (g) { g.textContent = `guadagno ${euro(Math.round(d * 100) / 100)}`; g.style.color = d >= 0 ? "var(--green)" : "var(--red)"; }
    }));
    $$("[data-scod]").forEach(i => i.addEventListener("input", () => { compsDi(i.dataset.scod).forEach(p => { p.daSet.codice = normCodice(i.value); }); segna(); }));
    $$("[data-xset]").forEach(b => b.addEventListener("click", () => {
      const comps = compsDi(b.dataset.xset), per = comps.flatMap(p => assegnatiA(p.id));
      if (per.length && !confirm(`Alcuni prodotti del set sono già di ${[...new Set(per.map(x => nomeVendita(x.v)))].join(", ")}: li cancello anche dai loro ordini. Continuo?`)) return;
      for (const p of comps) {
        acq.prodotti.splice(acq.prodotti.indexOf(p), 1);
        for (let k = collegamenti.length - 1; k >= 0; k--) if (collegamenti[k].prodottoId === p.id) collegamenti.splice(k, 1);
        if (a?.prodotti?.some(x => x.id === p.id)) scollegati.add(p.id);
      }
      segna(); disegna();
    }));
    // modulo nuovo set
    $("#np-set")?.addEventListener("click", () => { nuovoSet ||= { nome: "", codice: "", costo: "", qta: 1, comps: [{ nome: "", valore: "", pezzi: 1 }, { nome: "", valore: "", pezzi: 1 }, { nome: "", valore: "", pezzi: 1 }] }; disegna(); $("#ns-nome")?.focus(); });
    $("#ns-nome")?.addEventListener("change", () => { leggiNuovoSet(); const v = voceSet(nuovoSet.nome); if (v) { nuovoSet = setDaCatalogo(v, nuovoSet.qta); $(".set-form")?.remove(); disegna(); } });
    $$("[data-ncn]").forEach(i => i.addEventListener("change", () => {
      const v = $(`[data-ncv="${i.dataset.ncn}"]`); const pr = voceCatalogo(i.value)?.prezzo; if (pr && !v.value) v.value = inIt(pr); }));
    $("#ns-riga")?.addEventListener("click", () => { leggiNuovoSet(); nuovoSet.comps.push({ nome: "", valore: "", pezzi: 1 }); disegna(); $$("[data-ncn]").at(-1)?.focus(); });
    $("#ns-annulla")?.addEventListener("click", () => { nuovoSet = null; disegna(); });
    $("#ns-ok")?.addEventListener("click", () => { leggiNuovoSet(); if (aggiungiSet(nuovoSet)) { nuovoSet = null; disegna(); } });
    $$("[data-pq]").forEach(b => b.addEventListener("click", () => {
      const p = acq.prodotti[+b.dataset.pq], minimo = Math.max(1, somma(assegnatiA(p.id), x => x.qta) + (Number(p.aperti) || 0) + (Number(p.tolti) || 0));
      const nuova = qtaDi(p) + Number(b.dataset.d);
      if (nuova < minimo) return avviso(`Ne hai già assegnati ${minimo}: non posso scendere sotto`);
      p.qta = nuova; segna(); disegna();
    }));
    $$("[data-xp]").forEach(b => b.addEventListener("click", () => {
      const p = acq.prodotti[+b.dataset.xp], per = assegnatiA(p.id), dentro = contenutoDi(p.id);
      if (per.length && !confirm(`Questo prodotto è di ${per.map(x => nomeVendita(x.v)).join(", ")}. Se lo togli, lo cancello anche dal suo ordine. Continuo?`)) return;
      if (dentro.length && !confirm(`L'avevi aperto: tolgo anche ${dentro.map(x => x.nome).join(", ")}${dentro.some(x => assegnatiA(x.id).length) ? ", anche dagli ordini delle clienti a cui li avevi venduti" : ""}. Continuo?`)) return;
      for (const x of dentro) { acq.prodotti.splice(acq.prodotti.indexOf(x), 1); if (a?.prodotti?.some(y => y.id === x.id)) scollegati.add(x.id); }
      acq.prodotti.splice(acq.prodotti.indexOf(p), 1);
      for (let i = collegamenti.length - 1; i >= 0; i--) if (collegamenti[i].prodottoId === p.id) collegamenti.splice(i, 1);
      if (a?.prodotti?.some(x => x.id === p.id)) scollegati.add(p.id);
      segna(); disegna();
    }));
    const nomeIn = $("#np-nome"), costoIn = $("#np-costo"), codIn = $("#np-cod");
    const riempiDaCatalogo = () => {
      const daCod = voceDaCodice(nomeIn.value);          // scritto un codice al posto del nome
      if (daCod?.tipo === "set") { nuovoSet = setDaCatalogo(daCod.voce, parseInt($("#np-qta").value) || 1); nomeIn.value = ""; $(".set-form")?.remove(); disegna(); avviso("Set trovato: controlla e tocca “Aggiungi il set”"); return; }
      // il nome è anche quello di un set/calendario già visto: non cambio niente da sola (prima cancellava quello che stavi scrivendo), propongo soltanto
      $("#np-come-set")?.remove();
      if (!daCod && voceSet(nomeIn.value)?.componenti?.length) {
        const v = voceSet(nomeIn.value), link = document.createElement("button");
        link.id = "np-come-set"; link.className = "link link-piccolo";
        link.textContent = `Vuoi inserirlo con il suo contenuto (${v.componenti.length} prodotti)?`;
        link.addEventListener("click", () => { nuovoSet = setDaCatalogo(v, parseInt($("#np-qta").value) || 1); nomeIn.value = ""; $(".set-form")?.remove(); disegna(); });
        nomeIn.after(link);
      }
      if (daCod) { nomeIn.value = daCod.voce.nome; tipoNuovo = daCod.tipo; $$("[data-ntipo-acq]").forEach(x => x.classList.toggle("on", x.dataset.ntipoAcq === tipoNuovo)); }
      const c = modoTotale ? (voceCatalogo(nomeIn.value)?.prezzo ?? "") : costoDi(nomeIn.value, tipoNuovo);
      if (c !== "" && !costoIn.value) costoIn.value = inIt(c);
      codIn.value = codiceDi(nomeIn.value, tipoNuovo) || codIn.value;
      if (tipoNuovo === "bundle" && pezziBundleDi(nomeIn.value)) $("#np-qta").value = pezziBundleDi(nomeIn.value);
    };
    nomeIn.addEventListener("change", riempiDaCatalogo);
    nomeIn.addEventListener("keydown", e => { if (e.key === "Enter") { riempiDaCatalogo(); costoIn.focus(); } });
    $$("[data-ntipo-acq]").forEach(b => b.addEventListener("click", () => {
      tipoNuovo = b.dataset.ntipoAcq; $$("[data-ntipo-acq]").forEach(x => x.classList.toggle("on", x === b));
      if (nomeIn.value.trim()) { codIn.value = codiceDi(nomeIn.value, tipoNuovo); const c = modoTotale ? "" : costoDi(nomeIn.value, tipoNuovo); if (c !== "") costoIn.value = inIt(c);
        if (tipoNuovo === "bundle" && pezziBundleDi(nomeIn.value)) $("#np-qta").value = pezziBundleDi(nomeIn.value); }
    }));
    $("#np-conf")?.addEventListener("click", () => {
      const salva = { n: nomeIn.value, c: costoIn.value, q: $("#np-qta").value, k: codIn.value };
      nuovaConf = !nuovaConf; disegna(); $("#np-nome").value = salva.n; $("#np-costo").value = salva.c; $("#np-qta").value = salva.q; $("#np-cod").value = salva.k;
    });
    const aggiungi = () => {
      const nome = nomeIn.value.trim(); if (!nome) { nomeIn.focus(); return; }
      const p = { id: nuovoId(), nome, qta: Math.max(1, parseInt($("#np-qta").value) || 1), costo: modoTotale ? 0 : costoIn.value, tipoAcquisto: nuovaConf ? "singolo" : tipoNuovo, codice: normCodice(codIn.value),
        prezzo: modoTotale || regaloNuovo ? costoIn.value : (voceCatalogo(nome)?.prezzo ?? "") };
      if (regaloNuovo) { p.regalo = true; p.costo = 0; regaloNuovo = false; }
      if (nuovaConf) {
        const val = numIt($("#np-valore").value);
        if (!val) { $("#np-valore").focus(); return avviso("Scrivi quanto valgono a catalogo i prodotti dentro"); }
        p.confezione = { valore: val };
      }
      acq.prodotti.push(p); nuovaConf = false; tipoNuovo = "singolo"; segna(); disegna(); $("#np-nome").focus();
    };
    $("#np-add").addEventListener("click", aggiungi);
    costoIn.addEventListener("keydown", e => { if (e.key === "Enter") aggiungi(); });
    $$("[data-arr]").forEach(b => b.addEventListener("click", () => { acq.arrivato = b.dataset.arr === "1"; segna(); disegna(); }));
    collegaOmaggi(acq.omaggiRicevuti, "oa", disegna, segna);
    $("#a-del")?.addEventListener("click", elimina);
    $("#a-salva").addEventListener("click", salva);
  }

  // Lista da copiare per fare l'ordine sul sito Yves Rocher
  async function copiaCodici() {
    const righe = setsIn().map(({ info: d, comps }) => `${d.codice || "(manca il codice)"}  x${nSetDi(comps.map(x => x.p))}  ${d.nome}`).concat(acq.prodotti.filter(p => !p.daSet && !p.regalo && !p.apertoDa).map(p => {
      const pb = p.tipoAcquisto === "bundle" ? pezziBundleDi(p.nome) : 0;
      const quanti = pb && qtaDi(p) % pb === 0 ? qtaDi(p) / pb : qtaDi(p);
      return `${p.codice || "(manca il codice)"}  x${quanti}  ${p.nome}${p.tipoAcquisto === "bundle" ? " (bundle)" : ""}`;
    }));
    const testo = `Ordine Yves Rocher ${dataIt(acq.data)}\n` + righe.join("\n");
    try { await navigator.clipboard.writeText(testo); avviso(`Copiati ${plurale(righe.length, "codice", "codici")}`); }
    catch { alert(testo); }
    const mancano = acq.prodotti.filter(p => !p.daSet && !p.regalo && !p.apertoDa && !p.codice).length + setsIn().filter(s => !s.info.codice).length;
    if (mancano) setTimeout(() => avviso(`Attenzione: ${plurale(mancano, "prodotto è", "prodotti sono")} senza codice`), 2600);
  }

  // vendite da aggiornare: collegare le richieste, scollegare i prodotti tolti
  function modificheVendite(idAcq, prodottiFinali) {
    const costi = new Map(prodottiFinali.map(p => [p.id, p]));
    const toccate = new Map();
    for (const v of vendite) {
      let cambiata = false;
      const righe = (v.righe || []).map(r => {
        const link = collegamenti.find(c => c.venditaId === v.id && c.rigaId === r.id);
        if (link) { cambiata = true; const p = costi.get(link.prodottoId);
          return { ...r, fonte: { acquistoId: idAcq, prodottoId: link.prodottoId }, ...(isMia(v) && p ? { prezzo: numIt(p.costo) } : {}) }; }
        if (r.fonte?.acquistoId === idAcq && !costi.has(r.fonte.prodottoId)) { cambiata = true; return null; }   // prodotto tolto: sparisce anche dall'ordine della cliente
        return r;
      }).filter(Boolean);
      if (cambiata) toccate.set(v.id, { prima: v, dopo: righe.length ? { ...v, righe } : null });
    }
    return [...toccate.values()].map(t => ({ ref: refVendita(t.prima.id), prima: senzaId(t.prima), dopo: t.dopo ? senzaId(t.dopo) : null }));
  }

  async function salva() {
    if (!acq.prodotti.length) return avviso("Aggiungi almeno un prodotto");

    if (modoTotale && acq.prodotti.some(p => !valorePezzo(p) && !p.confezione && !p.apertoDa) && !confirm("Alcuni prodotti non hanno il prezzo di vendita: per loro il costo non si calcola bene. Salvo lo stesso?")) return;
    if (!modoTotale && acq.prodotti.some(p => p.regalo || p.apertoDa ? false : p.daSet ? !numIt(p.daSet.costoSet) : !numIt(p.costo)) && !confirm("Alcuni prodotti non hanno il costo: il guadagno non sarà giusto finché non lo scrivi. Salvo lo stesso?")) return;
    const codiciExtra = new Map(acq.prodotti.map(p => [p.id, { ...(p._cod || {}), [p.tipoAcquisto]: p.codice }]));
    if (nuovoSet && $("#ns-nome")) { leggiNuovoSet(); if (nuovoSet.nome.trim() && !confirm("Hai un set non ancora aggiunto: lo lascio fuori?")) return; }
    const st = modoTotale ? stime() : null;
    const prodotti = acq.prodotti.map(p => ({ id: p.id, nome: p.nome.trim(), qta: qtaDi(p), costo: st ? Math.round((st.get(p.id) || 0) * 100) / 100 : numIt(p.costo),
      tipoAcquisto: p.tipoAcquisto || "singolo", codice: normCodice(p.codice), ...(!p.daSet && numIt(p.prezzo) ? { prezzo: numIt(p.prezzo) } : {}), ...(p.regalo ? { regalo: true } : {}), ...(p.daOmaggio ? { daOmaggio: true } : {}), ...(p.costoFisso !== undefined && p.costoFisso !== null ? { costoFisso: Number(p.costoFisso) } : {}),
      ...(p.aperti ? { aperti: Number(p.aperti) } : {}), ...(p.tolti ? { tolti: Number(p.tolti) } : {}), ...(p.apertoDa ? { apertoDa: p.apertoDa, valoreSet: Number(p.valoreSet) || 0, pezziSet: Number(p.pezziSet) || 1 } : {}),
      ...(p.daSet ? { daSet: { id: p.daSet.id, nome: p.daSet.nome, codice: normCodice(p.daSet.codice), costoSet: numIt(p.daSet.costoSet) }, valoreSet: Number(p.valoreSet) || 0, pezziSet: pezziDi(p) } : {}),
      ...(p.confezione ? { confezione: { valore: numIt(p.confezione.valore) } } : {}) }));
    const fatturaVuota = modoTotale && !numIt(acq.totalePagato);
    const dati = { ...senzaId(acq), prodotti, spedizione: modoTotale ? 0 : numIt(acq.spedizione), totalePagato: modoTotale && !fatturaVuota ? numIt(acq.totalePagato) : null,
      attesaFattura: fatturaVuota, scontoStima: modoTotale ? Math.min(90, Math.max(0, numIt(acq.scontoStima))) : null, totaleStimato: null, arrivato: acq.arrivato !== false,
      arrivatoIl: acq.arrivato !== false ? (acq.arrivatoIl || oggi()) : null, aggiornato: new Date().toISOString() };
    const soglia = sogliaAcquisti(), mese = String(dati.data || "").slice(0, 7);
    if (soglia && mese) {
      const prima = spesoMese(mese, nuovoIdAcq), dopo = spesoMese(mese, nuovoIdAcq, totaleAcquisto(dati));
      const nomeMese = new Date(mese + "-01T00:00").toLocaleDateString("it-IT", { month: "long" });
      if (dopo >= soglia && prima < soglia && !confirm(`Attenzione: con quest'ordine a ${nomeMese} arrivi a ${euro(dopo)} di acquisti, sopra la soglia di ${euro(soglia)}: sulla parte in più paghi anche la tassa.\n\nSalvo lo stesso?`)) return;
    }
    const mv = modificheVendite(nuovoIdAcq, prodotti);
    const tolteDaClienti = mv.filter(m => !m.dopo || m.dopo.righe.length < m.prima.righe.length).length;
    const mod = [{ ref: refAcquisto(nuovoIdAcq), prima: a ? senzaId(a) : null, dopo: dati }, ...mv, ...venditeDaAssegnare(dati)];
    $("#a-salva").disabled = true;
    await scriviConAnnulla(mod, tolteDaClienti ? `Salvato · tolto anche da ${plurale(tolteDaClienti, "ordine di una cliente", "ordini di clienti")}` : null);
    // ricordo costo e codici per la prossima volta
    for (const { info: d, comps } of setsIn()) setDoc(doc(col("catalogo"), slug("set " + d.nome)), { nome: d.nome, tipo: "set",
      codiceSet: normCodice(d.codice) || null, costoSet: numIt(d.costoSet) || null, componenti: comps.map(({ p }) => ({ nome: p.nome, valore: Number(p.valoreSet) || 0, pezzi: pezziDi(p) })) }, { merge: true });
    // il prezzo di vendita dei prodotti del set diventa il prezzo suggerito quando li vendi
    for (const { comps } of setsIn()) for (const { p } of comps) if (p.valoreSet && !voceCatalogo(p.nome)?.prezzo)
      setDoc(doc(col("catalogo"), slug(p.nome)), { nome: p.nome, prezzo: Number(p.valoreSet) }, { merge: true });
    for (const p of prodotti) {
      if (p.daSet || p.apertoDa) continue;
      const agg = { nome: p.nome };
      if (p.costo && !p.confezione && !modoTotale && !p.regalo) agg[p.tipoAcquisto === "bundle" ? "costoBundle" : "costo"] = p.costo;
      if (p.prezzo && !voceCatalogo(p.nome)?.prezzo) agg.prezzo = p.prezzo;
      const cod = codiciExtra.get(p.id) || {};
      if (normCodice(cod.singolo)) agg.codiceSingolo = normCodice(cod.singolo);
      if (normCodice(cod.bundle)) agg.codiceBundle = normCodice(cod.bundle);
      if (Object.keys(agg).length > 1) setDoc(doc(col("catalogo"), slug(p.nome)), agg, { merge: true });
    }
    chiudiSheet(true);
    const nAss = [...perChi.values()].length;
    if (tolteDaClienti) {} else if (nAss) avviso(`✓ Salvato · ${plurale(nAss, "prodotto assegnato", "prodotti assegnati")}`); else
    avviso(a ? "✓ Ordine aggiornato" : collegamenti.length ? `✓ Salvato: ${plurale(collegamenti.length, "richiesta collegata", "richieste collegate")}` : "✓ Ordine salvato");
  }

  // prodotti assegnati dal selettore "Per chi": una vendita nuova per ogni cliente
  function venditeDaAssegnare(dati) {
    if (!perChi.size) return [];
    const indice = indiceProdotti([{ ...dati, id: nuovoIdAcq }]), gruppi = new Map();
    for (const p of acq.prodotti) {
      const chi = perChi.get(p.id); if (!chi) continue;
      const resto = qtaDi(p) - somma(assegnatiA(p.id), x => x.qta); if (resto <= 0) continue;
      const costo = indice.get(`${nuovoIdAcq}:${p.id}`)?.costoPezzo || 0;
      const prezzo = chi === IO ? Math.round(costo * 100) / 100 : (numIt(p.prezzo) || Number(p.valoreSet) || numIt(voceCatalogo(p.nome)?.prezzo) || 0);
      if (!gruppi.has(chi)) gruppi.set(chi, []);
      gruppi.get(chi).push({ id: nuovoId(), nome: p.nome.trim(), qta: resto, prezzo, consegnato: chi === IO && dati.arrivato, fonte: { acquistoId: nuovoIdAcq, prodottoId: p.id } });
    }
    return [...gruppi].map(([clienteId, righe]) => ({ ref: refVendita(nuovoId()), prima: null, dopo: { data: dati.data || oggi(), clienteId,
      pagato: clienteId === IO, pagatoIl: clienteId === IO ? (dati.data || oggi()) : null, note: "", sconto: 0, omaggiDati: [], riacquistoGiorni: null, righe,
      aggiornato: new Date().toISOString() } }));
  }

  async function elimina() {
    const usati = acq.prodotti.filter(p => assegnatiA(p.id).length).length;
    if (!confirm(usati ? `Eliminare l'ordine? ${plurale(usati, "prodotto è già assegnato", "prodotti sono già assegnati")} a delle clienti: li cancello anche dai loro ordini.` : "Eliminare questo ordine?")) return;
    const mod = [{ ref: refAcquisto(a.id), prima: senzaId(a), dopo: null }, ...modificheVendite(a.id, [])];
    await scriviConAnnulla(mod, "Ordine eliminato");
    chiudiSheet(true);
  }

  disegna();
  apriSheet();
}

// =====================================================================
// VENDITE (ordini delle clienti)
// =====================================================================
function renderVendite() {
  const indice = indiceProdotti(acquisti);
  const filtri = { tutte: () => true, pagare: v => !isMia(v) && !v.pagato, consegnare: v => (v.righe || []).some(r => !r.consegnato), ordinare: v => (v.righe || []).some(rigaDaOrdinare) };
  const lista = vendite.filter(filtri[filtroVendite]);
  const gruppi = vendite.filter(v => v.clienteId === STORICO);
  let h = gruppi.length ? `<div class="card b-gold" style="background:var(--gold-soft)"><h3>${plurale(gruppi.length, "ordine di gruppo", "ordini di gruppo")} dal vecchio file</h3>
    <div class="sub" style="color:var(--text)">Più clienti insieme nella stessa riga. Li divido io usando le sigle che avevi scritto (es. MTA, NR).</div>
    <div class="actions"><button class="primary" id="dividi-tutti">Dividili tu</button></div></div>` : "";
  h += `<div class="chips small-chips" style="margin-bottom:12px">${[["tutte", "Tutte"], ["pagare", "Da pagare"], ["consegnare", "Da consegnare"], ["ordinare", "Da ordinare"]]
    .map(([k, t]) => `<button class="chip ${filtroVendite === k ? "sel" : ""}" data-fv="${k}">${t}</button>`).join("")}</div>`;
  h += intestazioneLista("vendite", lista.length);
  if (!vendite.length) h += `<div class="empty"><div class="e-ico"></div><b>Nessuna vendita</b><br>Tocca “Ordine di una cliente” quando una cliente prende o ti chiede qualcosa.</div>`;
  else if (!lista.length) h += `<div class="empty">Niente in questo elenco</div>`;
  let meseCorr = "";
  for (const v of lista) {
    const m = String(v.data || "").slice(0, 7);
    if (m !== meseCorr) { meseCorr = m; h += `<div class="section"><h2 style="text-transform:capitalize">${new Date(m + "-01T00:00").toLocaleDateString("it-IT", { month: "long", year: "numeric" })}</h2></div>`; }
    const c = calcolaVendita(v, indice);
    const dc = (v.righe || []).filter(r => !r.consegnato).length;
    h += `<div class="card ${isMia(v) ? "b-pink" : "b-blue"} tap ${inSelezione("vendite") && selezione.ids.has(v.id) ? "scelta" : ""}" data-ven="${v.id}">
      <div class="row"><div class="who">${casella("vendite", v.id)}${avatarVendita(v)}<div><h3>${esc(nomeVendita(v))}</h3><div class="sub">${dataLunga(v.data)} · ${esc(elencoRighe(v.righe || []))}</div></div></div>
        <div style="text-align:right"><div class="amount num">${euro(isMia(v) ? c.costo : c.totale)}</div>
        ${!isMia(v) && c.guadagno ? `<div class="num" style="color:${c.guadagno > 0 ? "var(--green)" : "var(--red)"};font-size:14px;font-weight:700">${c.guadagno > 0 ? "+" : ""}${euro(c.guadagno)}</div>` : ""}</div></div>
      ${isMia(v) ? `<span class="badge c-pink">Per me</span>` : v.pagato ? `<span class="badge c-green">✓ Pagato</span>` : `<span class="badge c-pink">Da pagare</span>`}
      ${dc ? `<span class="badge c-orange">${dc} da consegnare</span>` : `<span class="badge c-green">✓ Consegnato</span>`}
      ${c.nDaOrdinare ? `<span class="badge c-blue">${c.nDaOrdinare} da ordinare</span>` : ""}
      ${inSelezione("vendite") ? "" : `<div class="rapidi">${!isMia(v) && !v.pagato ? `<button class="rapido c-green" data-rapido="pagato:${v.id}">Segna pagato</button>` : ""}
        ${(v.righe || []).some(consegnabile) ? `<button class="rapido c-orange" data-rapido="consegnato:${v.id}">Segna consegnato</button>` : ""}</div>`}
    </div>`;
  }
  $("#view").innerHTML = h + barraSelezione("vendite");
  $$("[data-fv]").forEach(b => b.addEventListener("click", () => { filtroVendite = b.dataset.fv; renderVendite(); }));
  collegaSelezione("vendite", lista.map(v => v.id), (id) => apriVendita(vendite.find(v => v.id === id)));
  $("#dividi-tutti")?.addEventListener("click", async () => {
    const r = dividiAutomaticamente(vendite, acquisti);
    if (!r.fatte) return alert("Non riesco a dividerli da sola: aprili uno per uno e tocca “Dividi tra le clienti”.");
    await scriviConAnnulla(r.mod, `${plurale(r.fatte, "ordine diviso", "ordini divisi")}${r.restano.length ? ` · ${r.restano.length} da fare a mano` : ""}`);
    if (r.restano.length || r.dedotte) setTimeout(() => alert(`Fatto! ${plurale(r.fatte, "ordine diviso", "ordini divisi")}.` +
      (r.dedotte ? `\n\nIn ${plurale(r.dedotte, "ordine", "ordini")} c'erano prodotti senza sigla: li ho dati all'unica cliente rimasta. Controlla aprendo la vendita.` : "") +
      (r.restano.length ? `\n\n${plurale(r.restano.length, "ordine resta", "ordini restano")} da dividere a mano: aprilo e tocca “Dividi tra le clienti”.` : "") +
      `\n\nI prezzi dei singoli prodotti li ho divisi io in proporzione: se li ricordi puoi correggerli.`), 300);
  });
}

// ---------- Scheda ordine di una cliente (a passaggi) ----------
function apriVendita(v, opz = {}) {
  const ven = v ? structuredClone(v) : { data: oggi(), clienteId: opz.clienteId || "", pagato: false, pagatoIl: null, note: "", sconto: 0, omaggiDati: [], riacquistoGiorni: null, righe: [] };
  ven.righe ||= []; ven.omaggiDati ||= [];
  ven.righe.forEach(r => { r.id ||= nuovoId(); });
  const idVen = v?.id || nuovoId();
  let modificato = false;
  const segna = () => { modificato = true; };
  sheetChiudi = () => !modificato || confirm("Uscire senza salvare? Le modifiche andranno perse.");
  let passo = v || opz.clienteId ? "cosa" : "chi";
  let cercaChi = "", mostraNuovaCliente = false, inAttesaConf = null, prodottoIniziale = opz.prodotto || null;
  const mia = () => ven.clienteId === IO;
  const eliminaVendita = async () => {
    if (!confirm("Eliminare questa vendita? I prodotti presi dal magazzino tornano disponibili.")) return;
    await scriviConAnnulla([{ ref: refVendita(v.id), prima: senzaId(v), dopo: null }], "Vendita eliminata");
    chiudiSheet(true);
  };
  eliminaCorrente = v ? eliminaVendita : null;

  const usoCorrente = () => {
    const m = new Map();
    for (const r of ven.righe) if (r.fonte) { const k = `${r.fonte.acquistoId}:${r.fonte.prodottoId}`; const u = m.get(k) || { qta: 0, valore: 0 };
      u.qta += qtaDi(r); u.valore += (Number(r.prezzo) || 0) * qtaDi(r); m.set(k, u); }
    return m;
  };
  const disponibili = () => magazzino(acquisti, vendite, { escludiVenditaId: v?.id, usoExtra: usoCorrente(), ancheInArrivo: true });
  const rimessi = [];                   // prodotti senza ordine d'origine rimessi in magazzino da quest'ordine
  const indice = () => indiceProdotti(acquisti);

  function prendiDalMagazzino(g, prezzo) {
    const f = g.fonti.find(x => x.disponibili > 0.004); if (!f) return avviso("Non ce n'è più in magazzino");
    const fonte = { acquistoId: f.acquistoId, prodottoId: f.prodottoId };
    if (g.confezione) {
      ven.righe.push({ id: nuovoId(), nome: inAttesaConf.nome, qta: 1, prezzo, fonte, consegnato: mia() && f.arrivato });
    } else {
      const uguale = ven.righe.find(r => r.fonte && r.fonte.acquistoId === fonte.acquistoId && r.fonte.prodottoId === fonte.prodottoId);
      if (uguale) uguale.qta = qtaDi(uguale) + 1;
      else ven.righe.push({ id: nuovoId(), nome: g.nome, qta: 1, fonte, consegnato: mia() && f.arrivato,
        prezzo: mia() ? Math.round(f.costoPezzo * 100) / 100 : (voceCatalogo(g.nome)?.prezzo ?? (indice().get(`${f.acquistoId}:${f.prodottoId}`)?.prodotto.prezzo || indice().get(`${f.acquistoId}:${f.prodottoId}`)?.prodotto.valoreSet || "")) });
    }
    segna();
  }

  const disegna = () => { ({ chi: passoChi, cosa: passoCosa, stato: passoStato })[passo](); };
  function indietro() {
    if (passo === "stato") passo = "cosa";
    else if (passo === "cosa" && !v && !opz.clienteId) passo = "chi";
    else return chiudiSheet();            // dal primo passo si esce (chiede conferma se c'è qualcosa di non salvato)
    disegna();
  }

  // Passo 1 — Per chi?
  function passoChi() {
    const recenti = new Set(vendite.map(x => x.clienteId));
    const ordinate = [...clienti].sort((a, b) => (recenti.has(b.id) - recenti.has(a.id)) || a.nome.localeCompare(b.nome, "it"));
    const filtrate = ordinate.filter(c => !cercaChi || chiave(c.nome).includes(chiave(cercaChi))).slice(0, 40);
    $("#sheet-body").innerHTML = testataSheet(v ? "Vendita" : "Ordine di una cliente", false, 1, true) + `
      <div class="sh-main">
        <div class="question">Per chi è?</div>
        <p class="q-hint">Tocca il nome della cliente, oppure “Per me” se è per te.</p>
        ${clienti.length > 8 ? `<input id="chi-cerca" class="search" placeholder="Cerca per nome" value="${esc(cercaChi)}">` : ""}
        <div class="chips">
          ${ven.clienteId === STORICO ? `<button class="chip sel" data-chi="${STORICO}">${esc(ven.clientiStorico)}</button>` : ""}
          <button class="chip me ${ven.clienteId === IO ? "sel" : ""}" data-chi="${IO}">Per me</button>
          ${filtrate.map(c => `<button class="chip ${ven.clienteId === c.id ? "sel" : ""}" data-chi="${c.id}">${esc(c.nome)}</button>`).join("")}
          <button class="chip new" id="chi-nuova">Nuova cliente</button>
        </div>
        <div id="box-nuova" class="${mostraNuovaCliente ? "" : "hidden"}" style="margin-top:16px">
          <label>Nome della nuova cliente</label><input id="nuova-nome" placeholder="Es. Giulia Rossi" autocomplete="off">
          <label>Cellulare (per WhatsApp, facoltativo)</label><input id="nuova-tel" type="tel" placeholder="333 1234567">
          <button class="big primary" id="nuova-ok" style="margin-top:12px">Aggiungi e continua</button>
        </div>
      </div>`;
    $("#sh-back").addEventListener("click", indietro);
    $("#chi-cerca")?.addEventListener("input", (e) => { cercaChi = e.target.value; const pos = e.target.selectionStart; passoChi(); const i = $("#chi-cerca"); i.focus(); i.setSelectionRange(pos, pos); });
    const scegli = (id) => {
      const eraMia = mia(); ven.clienteId = id; segna();
      if (mia() !== eraMia) { // prezzi: per me = costo
        const idx = indice();
        ven.righe.forEach(r => { if (mia()) { const c = costoRiga(r, idx); r.prezzo = c === null ? 0 : Math.round(c / qtaDi(r) * 100) / 100; } else r.prezzo = voceCatalogo(r.nome)?.prezzo ?? ""; });
      }
      if (prodottoIniziale) { if (!prodottoIniziale.confezione) prendiDalMagazzino(prodottoIniziale); else inAttesaConf = { gruppo: prodottoIniziale, nome: "" }; prodottoIniziale = null; }
      passo = "cosa"; disegna();
    };
    $$("[data-chi]").forEach(b => b.addEventListener("click", () => scegli(b.dataset.chi)));
    $("#chi-nuova").addEventListener("click", () => { mostraNuovaCliente = true; $("#box-nuova").classList.remove("hidden"); $("#nuova-nome").focus(); });
    $("#nuova-ok").addEventListener("click", async () => {
      const nome = $("#nuova-nome").value.trim(); if (!nome) return $("#nuova-nome").focus();
      const tel = $("#nuova-tel").value.trim();
      const ref = doc(col("clienti")); inBackground(setDoc(ref, { nome, telefono: tel, note: "" }));
      if (!clienti.some(c => c.id === ref.id)) clienti.push({ id: ref.id, nome, telefono: tel });
      mostraNuovaCliente = false; scegli(ref.id);
    });
    apriSheet();
  }

  // Passo 2 — Cosa?
  function passoCosa() {
    const disp = disponibili();
    const idx = indice();
    const tot = Math.max(0, somma(ven.righe, r => numIt(r.prezzo) * qtaDi(r)) - numIt(ven.sconto));
    mantieniScroll(() => {
    $("#sheet-body").innerHTML = testataSheet(nomeVendita(ven), !v && !opz.clienteId, 2, true) + `
      <div class="sh-main">
        <div class="question">${mia() ? "Cosa prendi per te?" : `Cosa ha preso ${esc(primoNome({ nome: nomeVendita(ven) }))}?`}</div>
        ${v || opz.clienteId ? `<button class="pill c-blue" id="cambia-chi" style="margin:0 0 10px">${esc(nomeVendita(ven))} · Cambia</button>` : ""}
        ${ven.clienteId === STORICO ? `<div class="banner" style="display:block">Ordine di gruppo dal vecchio file.<div class="actions" style="margin-top:8px"><button class="c-gold" id="dividi">Dividi tra le clienti</button></div></div>` : ""}
        <div class="items">${ven.righe.map((r, i) => { const daOrd = rigaDaOrdinare(r), c = costoRiga(r, idx); return `<div class="item riga-ven">
            <div class="i-name"><b>${esc(nomeArt(r))}</b><br><span class="tag-${daOrd ? "ordinare" : "scorta"}">${daOrd ? "da ordinare" : r.fonte && acquistoDi(r.fonte.acquistoId)?.prodotti.find(p => p.id === r.fonte.prodottoId)?.confezione ? "dalla confezione" : acquistoDi(r.fonte?.acquistoId)?.arrivato === false ? "in arrivo" : "dal magazzino"}</span>${r.codice ? ` <span class="cod-tag">${esc(r.codice)}</span>` : ""}
              ${mia() && c !== null ? `<span class="muted" style="font-size:13px"> · costo ${euro(c)}</span>` : ""}
              ${!daOrd && !mia() ? `<button class="link link-piccolo" data-mio="${i}">Era mio, non della cliente: rimettilo in magazzino</button>` : ""}
              ${daOrd && disp.some(g => !g.confezione && chiave(g.nome) === chiave(r.nome) && g.disponibili - g.inArrivo >= qtaDi(r)) ? `<button class="link link-piccolo" data-collega="${i}">Ce l'hai in magazzino: prendilo da lì</button>` : ""}</div>
            ${mia() ? "" : `<input class="prezzo-in" data-pr="${i}" inputmode="decimal" value="${esc(inIt(r.prezzo))}" placeholder="€" aria-label="Prezzo a pezzo">`}
            <div class="stepper mini"><button data-rq="${i}" data-d="-1">−</button><b>${qtaDi(r)}</b><button data-rq="${i}" data-d="1">＋</button></div>
          </div>`; }).join("")}</div>

        ${disp.length ? `<div class="scorta-box"><div class="gift-sub" style="margin-top:0">${disp.every(g => g.inArrivo >= g.disponibili) ? "In arrivo" : disp.some(g => g.inArrivo) ? "In magazzino o in arrivo" : "Nel tuo magazzino"}</div>
          <div class="hint" style="margin:-4px 0 8px">Devi vendere un prodotto che sta dentro un calendario o un cofanetto? Prima aprilo da Acquisti → Magazzino → “Apri”.</div>
          <div class="chips small-chips">${disp.map((g, i) => g.confezione
            ? `<button class="chip scorta ${inAttesaConf?.gruppo && chiave(inAttesaConf.gruppo.nome) === chiave(g.nome) ? "sel" : ""}" data-mag="${i}">${esc(g.nome)} <span class="muted">· ancora ${euro(g.disponibili)}</span></button>`
            : `<button class="chip scorta" data-mag="${i}">${esc(g.nome)} <span class="muted">· ${g.inArrivo >= g.disponibili ? `${g.disponibili} in arrivo` : g.inArrivo ? `${g.disponibili - g.inArrivo} + ${g.inArrivo} in arrivo` : g.disponibili}</span></button>`).join("")}</div>
          ${inAttesaConf ? `<div class="add-box" style="margin-top:10px;box-shadow:none"><div class="tag-scorta big-tag">Dal ${esc(inAttesaConf.gruppo.nome)} <button class="x-mini" id="annulla-conf">×</button></div>
            <input id="conf-nome" placeholder="Quale prodotto? Es. siero" autocomplete="off" list="dl-prodotti">
            <div class="two-col"><input id="conf-prezzo" inputmode="decimal" placeholder="${mia() ? "Valore a catalogo €" : "Prezzo di vendita €"}"><button class="c-orange" id="conf-add">＋ Aggiungi</button></div></div>` : ""}
        </div>` : ""}

        <div class="add-box">
          <div class="gift-sub" style="margin:0">${disp.length ? "Non è in magazzino? Da ordinare" : "Prodotto da ordinare"}</div>
          <div class="ord-riga"><input id="ord-cod" class="cod-in" placeholder="Codice" autocapitalize="characters" spellcheck="false" autocomplete="off">
            <input id="ord-nome" list="dl-prodotti" placeholder="Nome del prodotto" autocomplete="off"></div>
          <div class="two-col"><input id="ord-prezzo" inputmode="decimal" placeholder="${mia() ? "(per te: conta il costo)" : "Prezzo di vendita €"}" ${mia() ? "disabled" : ""}>
            <button class="c-blue" id="ord-add">＋ Aggiungi</button></div>
          <div class="hint" style="margin:0">Lo ritrovi nell'ordine a Yves Rocher, tra le richieste da ordinare.</div>
        </div>

        ${mia() ? "" : `<div class="total-line"><span>Totale</span><b class="num">${euro(tot)}</b></div>
        <details class="more" ${numIt(ven.sconto) ? "open" : ""}><summary>Hai fatto uno sconto?</summary>
          <label>Sconto in euro sul totale</label><input id="v-sconto" inputmode="decimal" placeholder="0" value="${esc(inIt(ven.sconto || ""))}"></details>`}
      </div>
      <div class="sh-foot"><button class="big primary" id="avanti">Avanti →</button></div>`;
    });
    $("#sh-back").addEventListener("click", indietro);
    $("#cambia-chi")?.addEventListener("click", () => { cercaChi = ""; passo = "chi"; disegna(); });
    $("#dividi")?.addEventListener("click", () => { if (modificato && !confirm("Le modifiche non salvate andranno perse. Continuo?")) return; sheetChiudi = null; apriDividi(v); });
    $$("[data-pr]").forEach(i => i.addEventListener("input", () => { ven.righe[+i.dataset.pr].prezzo = i.value; segna();
      const t = Math.max(0, somma(ven.righe, r => numIt(r.prezzo) * qtaDi(r)) - numIt(ven.sconto)); if ($(".total-line b")) $(".total-line b").textContent = euro(t); }));
    // ordine misto: un prodotto era tuo (es. calendario) → esce dall'ordine della cliente e torna in magazzino, non è un credito
    $$("[data-mio]").forEach(b => b.addEventListener("click", () => {
      const r = ven.righe[+b.dataset.mio];
      if (!confirm(`${r.nome}: lo tolgo dall'ordine di ${nomeVendita(ven)} e lo rimetto nel tuo magazzino. La cliente non te lo deve più. Continuo?`)) return;
      ven.righe.splice(+b.dataset.mio, 1);
      if (!r.fonte) { const c = costoRiga(r, idx); rimessi.push({ nome: r.nome, qta: qtaDi(r), costoPezzo: c === null ? 0 : c / qtaDi(r), prezzo: numIt(r.prezzo) }); }
      segna(); passoCosa(); avviso(`${r.nome}: rimesso in magazzino quando salvi`);
    }));
    // una richiesta "da ordinare" che in realtà è già in magazzino (es. dal contenuto di un calendario)
    $$("[data-collega]").forEach(b => b.addEventListener("click", () => {
      const r = ven.righe[+b.dataset.collega], g = disp.find(x => !x.confezione && chiave(x.nome) === chiave(r.nome));
      const f = g?.fonti.find(x => x.arrivato && x.disponibili >= qtaDi(r)); if (!f) return avviso("Non ce n'è abbastanza in magazzino");
      r.fonte = { acquistoId: f.acquistoId, prodottoId: f.prodottoId }; segna(); passoCosa(); avviso(`${r.nome}: preso dal magazzino`);
    }));
    $$("[data-rq]").forEach(b => b.addEventListener("click", () => {
      const r = ven.righe[+b.dataset.rq], d = Number(b.dataset.d);
      if (d > 0 && r.fonte) {
        const g = disp.find(x => !x.confezione && chiave(x.nome) === chiave(r.nome));
        const prodotto = acquistoDi(r.fonte.acquistoId)?.prodotti.find(p => p.id === r.fonte.prodottoId);
        if (prodotto?.confezione) return avviso("Per un altro prodotto della confezione usa il pulsante");
        if (!g) return avviso("Non ce n'è altro in magazzino");
        const f = g.fonti.find(x => x.acquistoId === r.fonte.acquistoId && x.prodottoId === r.fonte.prodottoId && x.disponibili > 0);
        if (f) r.qta = qtaDi(r) + 1; else prendiDalMagazzino(g);
      } else {
        r.qta = qtaDi(r) + d;
        if (r.qta <= 0) ven.righe.splice(+b.dataset.rq, 1);
      }
      segna(); passoCosa();
    }));
    $$("[data-mag]").forEach(b => b.addEventListener("click", () => {
      const g = disp[+b.dataset.mag];
      if (g.confezione) { inAttesaConf = { gruppo: g }; passoCosa(); $("#conf-nome")?.focus(); }
      else { prendiDalMagazzino(g); passoCosa(); }
    }));
    $("#annulla-conf")?.addEventListener("click", () => { inAttesaConf = null; passoCosa(); });
    $("#conf-add")?.addEventListener("click", () => {
      const nome = $("#conf-nome").value.trim(); if (!nome) return $("#conf-nome").focus();
      const prezzo = numIt($("#conf-prezzo").value); if (!prezzo) return $("#conf-prezzo").focus();
      inAttesaConf.nome = nome;
      prendiDalMagazzino(inAttesaConf.gruppo, prezzo);
      if (mia()) { const r = ven.righe.at(-1); const c = costoRiga(r, indice()); r.valoreCatalogo = prezzo; r.prezzo = c === null ? 0 : Math.round(c * 100) / 100; }
      inAttesaConf = null; passoCosa();
    });
    const ordNome = $("#ord-nome"), ordPrezzo = $("#ord-prezzo");
    const ordCod = $("#ord-cod");
    ordNome.addEventListener("change", () => { const p = voceCatalogo(ordNome.value)?.prezzo; if (p && !ordPrezzo.value && !mia()) ordPrezzo.value = inIt(p);
      if (!ordCod.value) ordCod.value = codiceDi(ordNome.value, "singolo"); });
    // dal codice ritrovo nome e prezzo, se l'hai già usato
    ordCod.addEventListener("change", () => { const t = voceDaCodice(ordCod.value); if (!t || t.tipo === "set") return;
      if (!ordNome.value.trim()) ordNome.value = t.voce.nome;
      if (t.voce.prezzo && !ordPrezzo.value && !mia()) ordPrezzo.value = inIt(t.voce.prezzo); });
    const aggOrd = () => {
      const nome = ordNome.value.trim(); if (!nome) { ordNome.focus(); return false; }
      ven.righe.push({ id: nuovoId(), nome, qta: 1, prezzo: mia() ? 0 : numIt(ordPrezzo.value), consegnato: false, ...(normCodice(ordCod.value) ? { codice: normCodice(ordCod.value) } : {}) });
      segna(); return true;
    };
    $("#ord-add").addEventListener("click", () => { if (aggOrd()) { passoCosa(); $("#ord-nome").focus(); } });
    ordPrezzo.addEventListener("keydown", e => { if (e.key === "Enter") $("#ord-add").click(); });
    $("#v-sconto")?.addEventListener("input", e => { ven.sconto = numIt(e.target.value); segna();
      $(".total-line b").textContent = euro(Math.max(0, somma(ven.righe, r => numIt(r.prezzo) * qtaDi(r)) - numIt(ven.sconto))); });
    $("#avanti").addEventListener("click", () => {
      if (ordNome.value.trim()) aggOrd();
      if (!ven.righe.length) return avviso("Aggiungi almeno un prodotto");
      if (!mia() && ven.righe.some(r => !numIt(r.prezzo)) && !confirm("Alcuni prodotti non hanno il prezzo di vendita. Vado avanti lo stesso?")) return;
      passo = "stato"; disegna();
    });
    apriSheet();
  }

  // Passo 3 — Pagato, consegnato, omaggi
  function passoStato() {
    const pronta = { ...ven, righe: ven.righe.map(r => ({ ...r, prezzo: numIt(r.prezzo) })), sconto: numIt(ven.sconto) };
    const c = calcolaVendita(pronta, indice());
    const giac = giacenzaOmaggi([...acquistiComeOrdini(acquisti), ...venditeComeOrdini([...vendite.filter(x => x.id !== v?.id), { ...ven, id: idVen }])], movimenti);
    mantieniScroll(() => {
    $("#sheet-body").innerHTML = testataSheet(nomeVendita(ven), true, 3, true) + `
      <div class="sh-main">
        <div class="question">Ultime cose</div>
        <p class="q-hint">${mia() ? `Costo per te ${euro(c.costo)}` : `Totale ${euro(c.totale)}`}</p>
        ${mia() ? "" : `<div class="yesno"><div class="yn-q">Ha già pagato?</div><div class="yn-b">
          <button data-pag="1" class="${ven.pagato ? "on-yes" : ""}">Sì</button><button data-pag="0" class="${!ven.pagato ? "on-no" : ""}">Non ancora</button></div></div>`}
        <div class="yesno"><div class="yn-q">${mia() ? "Cosa hai già preso?" : "Cosa le hai già consegnato?"}</div>
          ${ven.righe.map((r, i) => rigaDaOrdinare(r)
            ? `<div class="spunta disab"><span class="box"></span>${esc(nomeArt(r))} <span class="muted" style="margin-left:auto;font-size:13px">da ordinare</span></div>`
            : `<button class="spunta ${r.consegnato ? "on" : ""}" data-cons="${i}"><span class="box">${r.consegnato ? "✓" : ""}</span>${esc(nomeArt(r))}${!rigaArrivata(r) ? ` <span class="muted" style="margin-left:auto;font-size:13px">in arrivo</span>` : ""}</button>`).join("")}
          ${ven.righe.filter(r => !rigaDaOrdinare(r)).length > 1 ? `<div class="yn-b" style="margin-top:10px"><button data-tutti="1">✓ Tutto</button><button data-tutti="0">Niente</button></div>` : ""}</div>
        ${mia() ? "" : `<div class="yesno"><div class="yn-q">Le hai regalato qualcosa?</div>
          ${editorOmaggi(ven.omaggiDati, "ov", giac.filter(x => x.giacenza > 0).map(x => ({ nome: x.nome, giacenza: x.giacenza })), "Altro omaggio")}</div>
        <div class="yesno"><div class="yn-q">Ricordami di risentirla</div><div class="chips">
          ${[["", "No"], ["30", "Tra 1 mese"], ["60", "Tra 2 mesi"], ["90", "Tra 3 mesi"]].map(([k, t]) =>
            `<button class="chip ${String(ven.riacquistoGiorni || "") === k ? "sel" : ""}" data-ric="${k}">${t}</button>`).join("")}</div></div>
        <div class="result ${c.guadagno >= 0 ? "c-green" : "c-pink"}"><div class="r-lbl">Ci guadagni</div><div class="r-val num">${euro(c.guadagno)}</div>
          <div class="r-sub">Venduto ${euro(c.totale)} · costo ${euro(c.costo)}</div>
          ${c.nDaOrdinare ? `<div class="r-sub">${plurale(c.nDaOrdinare, "prodotto da ordinare non è", "prodotti da ordinare non sono")} ancora conteggiati</div>` : ""}</div>`}
        <label>Data</label><input type="date" id="v-data" value="${esc(ven.data)}">
        <label>Note</label><textarea id="v-note">${esc(ven.note)}</textarea>
        ${v ? `<button class="danger" id="v-del" style="width:100%;margin-top:12px">Elimina questa vendita</button>` : ""}
      </div>
      <div class="sh-foot"><button class="big primary" id="v-salva">✓ Salva</button></div>`;
    });
    const rid = () => passoStato();
    $("#sh-back").addEventListener("click", indietro);
    $$("[data-pag]").forEach(b => b.addEventListener("click", () => { ven.pagato = b.dataset.pag === "1"; segna(); rid(); }));
    $$("[data-cons]").forEach(b => b.addEventListener("click", () => { const r = ven.righe[+b.dataset.cons]; r.consegnato = !r.consegnato; segna(); rid(); }));
    $$("[data-tutti]").forEach(b => b.addEventListener("click", () => { ven.righe.forEach(r => { if (!rigaDaOrdinare(r)) r.consegnato = b.dataset.tutti === "1"; }); segna(); rid(); }));
    $$("[data-ric]").forEach(b => b.addEventListener("click", () => { ven.riacquistoGiorni = b.dataset.ric ? Number(b.dataset.ric) : null; segna(); rid(); }));
    if (!mia()) collegaOmaggi(ven.omaggiDati, "ov", rid, segna);
    $("#v-data").addEventListener("change", e => { ven.data = e.target.value; segna(); });
    $("#v-note").addEventListener("input", e => { ven.note = e.target.value; segna(); });
    $("#v-del")?.addEventListener("click", eliminaVendita);
    $("#v-salva").addEventListener("click", async () => {
      const dati = { ...senzaId(ven), righe: ven.righe.map(r => ({ ...r, prezzo: numIt(r.prezzo), qta: qtaDi(r), consegnato: !!r.consegnato })),
        sconto: numIt(ven.sconto), pagato: mia() ? true : !!ven.pagato, aggiornato: new Date().toISOString() };
      dati.pagatoIl = dati.pagato ? (v?.pagato ? (v.pagatoIl || ven.data) : oggi()) : null;
      if (mia()) dati.pagatoIl = ven.data;
      $("#v-salva").disabled = true;
      const mod = [{ ref: refVendita(idVen), prima: v ? senzaId(v) : null, dopo: dati.righe.length ? dati : null }];
      if (rimessi.length) {   // vanno in un ordine arrivato (quello più vicino prima della vendita) con il loro costo: le spese non cambiano
        const arrivati = acquisti.filter(x => x.arrivato !== false), dest = arrivati.find(x => String(x.data) <= String(dati.data)) || arrivati[0];
        if (dest) mod.push({ ref: refAcquisto(dest.id), prima: senzaId(dest), dopo: { ...senzaId(dest), prodotti: [...(dest.prodotti || []),
          ...rimessi.map(x => ({ id: nuovoId(), nome: x.nome, qta: x.qta, costo: Math.round(x.costoPezzo * 100) / 100, costoFisso: Math.round(x.costoPezzo * 10000) / 10000,
            tipoAcquisto: "singolo", codice: "", ...(x.prezzo ? { prezzo: x.prezzo } : {}) }))] } });
      }
      await scriviConAnnulla(mod, rimessi.length ? "Salvato · rimesso in magazzino" : null);
      if (!mia()) for (const r of dati.righe) if (r.prezzo) setDoc(doc(col("catalogo"), slug(r.nome)), { nome: r.nome, prezzo: r.prezzo }, { merge: true });
      // il codice scritto qui finisce nei codici ricordati (se per quel prodotto non ce n'era già uno)
      for (const r of dati.righe) if (r.codice && !codiceDi(r.nome, "singolo")) inBackground(setDoc(doc(col("catalogo"), slug(r.nome)), { nome: r.nome, codiceSingolo: r.codice }, { merge: true }));
      chiudiSheet(true);
      const nuoveRich = dati.righe.filter(rigaDaOrdinare).length - (v?.righe || []).filter(rigaDaOrdinare).length;
      avviso(nuoveRich > 0 ? `Salvato: ${plurale(nuoveRich, "prodotto aggiunto", "prodotti aggiunti")} a “Da ordinare” in Acquisti` : v ? "✓ Vendita aggiornata" : "✓ Vendita salvata");
    });
  }

  disegna();
}

// ---------- Dividere un ordine di gruppo (dal vecchio Excel) ----------
// 1) prepara: prodotti del gruppo, persona proposta dalle sigle (MTA, NR, io…), budget del vecchio file
function preparaDivisione(G, venArr, acqArr) {
  const indice = indiceProdotti(acqArr);
  const fonteG = (G.righe || []).find(r => r.fonte)?.fonte;
  const A = fonteG && acqArr.find(a => a.id === fonteG.acquistoId);
  if (!A) return null;
  const nomi = String(G.clientiStorico || "").split(",").map(x => x.trim()).filter(Boolean);
  const I = venArr.find(x => isMia(x) && x.migrataDa && x.migrataDa === G.migrataDa && (x.righe || []).some(r => r.nome === "Acquisti personali"));
  const voci = dividiProdotti((G.righe || []).map(r => r.nome).join(", ")).map(x => {
    const ab = abbinaSigla(x.sigla, nomi);
    return { nome: x.nome, qta: x.qta, sigla: x.siglaPropria ? x.sigla : null, chi: ab === null ? null : ab === "io" ? IO : "n" + ab, prezzo: "" };
  });
  return { G, A, I, nomi, voci,
    budgetC: calcolaVendita(G, indice).totale,
    budgetM: I ? somma(I.righe, r => (r.valoreCatalogo ?? r.prezzo) * qtaDi(r)) : 0,
    costoC: somma(G.righe, r => costoRiga(r, indice) || 0),
    costoM: I ? somma(I.righe, r => costoRiga(r, indice) || 0) : 0 };
}
// 2) completa da sola quando c'è un solo modo sensato: resta una sola cliente senza prodotti → i prodotti senza sigla vanno a lei
function completaAssegnazioni(d) {
  const senza = d.voci.filter(x => !x.chi);
  if (!senza.length) return true;
  const usate = new Set(d.voci.map(x => x.chi).filter(Boolean));
  const libere = d.nomi.map((n, j) => "n" + j).filter(k => !usate.has(k));
  if (libere.length === 1) { senza.forEach(x => { x.chi = libere[0]; x.dedotto = true; }); return true; }
  return false;
}
// divide un budget tra i prodotti: prezzi scritti + il resto in proporzione (prezzi di catalogo se li conosco, altrimenti quantità)
function ripartisci(lista, budget) {
  const scritti = somma(lista.filter(x => x.prezzo !== ""), x => numIt(x.prezzo));
  const vuoti = lista.filter(x => x.prezzo === "");
  const resto = Math.round((budget - scritti) * 100) / 100;
  if (vuoti.length && resto < 0) return `I prezzi scritti superano il totale di ${euro(budget)}`;
  if (!vuoti.length && Math.abs(resto) > 0.01) return `I prezzi devono fare in tutto ${euro(budget)} (ora ${euro(scritti)})`;
  const conCatalogo = vuoti.length && vuoti.every(x => voceCatalogo(x.nome)?.prezzo);
  const peso = (x) => (conCatalogo ? voceCatalogo(x.nome).prezzo : 1) * x.qta;
  const totPeso = somma(vuoti, peso) || 1;
  let dato = 0;
  vuoti.forEach((x, k) => { x._tot = k === vuoti.length - 1 ? Math.round((resto - dato) * 100) / 100 : Math.round(resto * peso(x) / totPeso * 100) / 100; dato += x._tot; });
  lista.filter(x => x.prezzo !== "").forEach(x => { x._tot = numIt(x.prezzo); });
  return null;
}
// 3) calcola le scritture: nuove vendite per cliente, "per me", prodotti in magazzino, acquisto aggiornato
function calcolaDivisione(d, idPerNome, nuoviClienti) {
  const { G, A, I, nomi, voci, budgetC, budgetM, costoC, costoM } = d;
  if (!voci.length) return { err: "Non riesco a leggere i prodotti di quest'ordine" };
  if (voci.some(x => !x.chi)) return { err: "Scegli a chi va ogni prodotto" };
  const clientiL = voci.filter(x => x.chi.startsWith("n")), mieiL = voci.filter(x => x.chi === IO || x.chi === "magazzino");
  const err = ripartisci(clientiL, budgetC) || (mieiL.length ? ripartisci(mieiL, budgetM) : null);
  if (err) return { err };
  if (budgetM > 0.004 && !mieiL.length) return { err: "Nel vecchio file c'erano tuoi acquisti: assegna a te o al magazzino almeno un prodotto" };
  const vecchiProd = new Set([...G.righe, ...(I?.righe || [])].map(r => r.fonte?.prodottoId).filter(Boolean));
  const nuovi = [];
  const prodottoPer = (x, costoPool, budgetPool) => {
    const p = { id: nuovoId(), nome: x.nome, qta: x.qta, costo: budgetPool > 0 ? Math.round(costoPool * x._tot / budgetPool / x.qta * 10000) / 10000 : 0 };
    nuovi.push(p); return p;
  };
  const idCliente = (nome) => {
    const k = chiave(nome);
    if (!idPerNome.has(k)) { const id = nuovoId(); idPerNome.set(k, id); nuoviClienti.push({ id, nome }); }
    return idPerNome.get(k);
  };
  const base = { data: G.data, note: "", sconto: 0, omaggiDati: [], riacquistoGiorni: null };
  const venditeNuove = [];
  for (let j = 0; j < nomi.length; j++) {
    const sue = clientiL.filter(x => x.chi === "n" + j); if (!sue.length) continue;
    venditeNuove.push({ ...base, id: nuovoId(), clienteId: idCliente(nomi[j]), pagato: !!G.pagato, pagatoIl: G.pagatoIl || null,
      righe: sue.map(x => { const p = prodottoPer(x, costoC, budgetC);
        return { id: nuovoId(), nome: x.nome, qta: x.qta, prezzo: Math.round(x._tot / x.qta * 10000) / 10000, consegnato: G.righe[0]?.consegnato !== false, fonte: { acquistoId: A.id, prodottoId: p.id } }; }) });
  }
  const perMe = mieiL.filter(x => x.chi === IO);
  if (perMe.length) venditeNuove.push({ ...base, id: nuovoId(), clienteId: IO, pagato: true, pagatoIl: G.data,
    righe: perMe.map(x => { const p = prodottoPer(x, costoM, budgetM);
      return { id: nuovoId(), nome: x.nome, qta: x.qta, prezzo: p.costo, valoreCatalogo: Math.round(x._tot / x.qta * 100) / 100, consegnato: true, fonte: { acquistoId: A.id, prodottoId: p.id } }; }) });
  mieiL.filter(x => x.chi === "magazzino").forEach(x => prodottoPer(x, costoM, budgetM));
  const nuovoA = { ...A, prodotti: [...A.prodotti.filter(p => !vecchiProd.has(p.id)), ...nuovi] };
  return { nVendite: venditeNuove.length, mod: [
    { ref: refAcquisto(A.id), prima: senzaId(A), dopo: senzaId(nuovoA) },
    { ref: refVendita(G.id), prima: senzaId(G), dopo: null },
    ...(I ? [{ ref: refVendita(I.id), prima: senzaId(I), dopo: null }] : []),
    ...venditeNuove.map(x => ({ ref: refVendita(x.id), prima: null, dopo: senzaId(x) }))] };
}
const modClienti = (lista) => lista.map(c => ({ ref: doc(col("clienti"), c.id), prima: null, dopo: { nome: c.nome, telefono: "", note: "" } }));

// Divide da sola tutti gli ordini di gruppo che riesce a capire
function dividiAutomaticamente(venArr, acqArr, clientiExtra = []) {
  const idPerNome = new Map([...clienti, ...clientiExtra].map(c => [chiave(c.nome), c.id]));
  const nuoviClienti = [], mod = [], restano = [];
  let fatte = 0, dedotte = 0;
  for (const G of venArr.filter(v => v.clienteId === STORICO)) {
    const d = preparaDivisione(G, venArr, acqArr);
    if (!d || !completaAssegnazioni(d)) { restano.push(G); continue; }
    const r = calcolaDivisione(d, idPerNome, nuoviClienti);
    if (r.err) { restano.push(G); continue; }
    mod.push(...r.mod); fatte++; if (d.voci.some(x => x.dedotto)) dedotte++;
  }
  return { mod: [...modClienti(nuoviClienti), ...mod], fatte, dedotte, restano };
}
async function applicaModifiche(mod) {
  for (let i = 0; i < mod.length; i += 400) {
    const b = writeBatch(db);
    mod.slice(i, i + 400).forEach(m => m.dopo ? b.set(m.ref, pulisci(m.dopo)) : b.delete(m.ref));
    await b.commit();
  }
}

// Schermata per dividere a mano (controllare o correggere la proposta)
function apriDividi(G) {
  const d = preparaDivisione(G, vendite, acquisti);
  if (!d) { avviso("Questo ordine non ha i costi collegati: non posso dividerlo"); return; }
  completaAssegnazioni(d);
  const { nomi, voci, budgetC, budgetM } = d;
  sheetChiudi = null;
  const disegna = () => mantieniScroll(() => {
    const assC = somma(voci.filter(x => x.chi?.startsWith("n")), x => numIt(x.prezzo)), assM = somma(voci.filter(x => x.chi === IO || x.chi === "magazzino"), x => numIt(x.prezzo));
    const chip = (x, i, val, testo, cls = "") => `<button class="chip ${cls} ${x.chi === val ? "sel" : ""}" data-chi-div="${i}" data-val="${val}">${testo}</button>`;
    $("#sheet-body").innerHTML = testataSheet("Chi ha preso cosa?", false) + `
      <div class="sh-main">
        <div class="question">Chi ha preso cosa?</div>
        <p class="q-hint">Ho già proposto la persona usando le sigle che avevi scritto (es. MTA, NR): controlla e tocca per cambiare.</p>
        <div class="card" style="font-size:15px">
          <div class="money-row"><span>Pagato dalle clienti</span><b class="num">${euro(assC)} di ${euro(budgetC)}</b></div>
          ${budgetM ? `<div class="money-row"><span>Tuoi / magazzino</span><b class="num">${euro(assM)} di ${euro(budgetM)}</b></div>` : ""}
          <div class="hint">Se non sai un prezzo lascialo vuoto: divido il resto io.</div></div>
        ${voci.map((x, i) => `<div class="card div-item ${x.chi ? "" : "da-fare"}">
          <div class="row"><b>${x.qta > 1 ? x.qta + "× " : ""}${esc(x.nome)}</b>${x.sigla ? `<span class="badge c-gold" style="margin:0">(${esc(x.sigla)})</span>` : x.dedotto ? `<span class="badge c-blue" style="margin:0">dedotto</span>` : ""}</div>
          <div class="chips small-chips" style="margin:10px 0">${nomi.map((n, j) => chip(x, i, "n" + j, esc(n.split(" ")[0]))).join("")}
            ${budgetM ? chip(x, i, IO, "Me", "me") + chip(x, i, "magazzino", "Magazzino", "scorta") : ""}</div>
          <input data-prezzo-div="${i}" inputmode="decimal" placeholder="Prezzo € (facoltativo)" value="${esc(x.prezzo)}"></div>`).join("")}
      </div>
      <div class="sh-foot"><button class="big primary" id="div-ok">Dividi</button></div>`;
    $("#sh-back").addEventListener("click", () => chiudiSheet());
    $$("[data-chi-div]").forEach(b => b.addEventListener("click", () => { const x = voci[+b.dataset.chiDiv]; x.chi = b.dataset.val; x.dedotto = false; disegna(); }));
    $$("[data-prezzo-div]").forEach(inp => inp.addEventListener("change", () => { voci[+inp.dataset.prezzoDiv].prezzo = inp.value; disegna(); }));
    $("#div-ok").addEventListener("click", conferma);
  });
  async function conferma() {
    $$("[data-prezzo-div]").forEach(inp => { voci[+inp.dataset.prezzoDiv].prezzo = inp.value; });
    const nuoviClienti = [];
    const r = calcolaDivisione(d, new Map(clienti.map(c => [chiave(c.nome), c.id])), nuoviClienti);
    if (r.err) { avviso(r.err); $(".div-item.da-fare")?.scrollIntoView({ behavior: "smooth", block: "center" }); return; }
    await scriviConAnnulla([...modClienti(nuoviClienti), ...r.mod], `Diviso tra ${plurale(r.nVendite, "vendita", "vendite")}`);
    chiudiSheet(true);
  }
  disegna();
  apriSheet();
}

// =====================================================================
// OGGI
// =====================================================================
function perCliente(lista, chiaveDi) {
  const m = new Map();
  for (const x of lista) { const k = chiaveDi(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); }
  return [...m.entries()];
}

function renderHome() {
  if (!acquisti.length && !vendite.length && !clienti.length) {
    $("#view").innerHTML = `<div class="welcome">
      <h2>Benvenuta!</h2>
      <div>Qui segni cosa compri da Yves Rocher, cosa vendi alle clienti e quanto guadagni.</div>
      <ol><li>Se hai il vecchio file Excel, importalo.</li><li>Poi usa il pulsante verde ＋ per i nuovi ordini.</li></ol>
      <div class="stack"><button id="w-import">Importa il vecchio Excel</button><button id="w-new" class="primary">＋ Inizia</button></div></div>`;
    $("#w-import").addEventListener("click", sceltaFileExcel);
    $("#w-new").addEventListener("click", sceltaNuovo);
    return;
  }
  const indice = indiceProdotti(acquisti);
  const clienteDi = (v) => v.clienteId === STORICO ? STORICO + ":" + v.clientiStorico : v.clienteId;
  // richieste da ordinare
  const richieste = vendite.flatMap(v => (v.righe || []).filter(rigaDaOrdinare).map(r => ({ v, r })));
  // da consegnare: prodotti arrivati e non ancora dati
  const consegne = perCliente(vendite.flatMap(v => (v.righe || []).filter(r => !r.consegnato && !rigaDaOrdinare(r) && rigaArrivata(r)).map(r => ({ v, r }))), x => clienteDi(x.v));
  // da incassare
  const incassi = perCliente(vendite.filter(v => !isMia(v) && !v.pagato).map(v => ({ v, c: calcolaVendita(v, indice) })), x => clienteDi(x.v));
  const totIncassi = somma(incassi.flatMap(([, l]) => l), x => x.c.totale);
  const inArrivo = acquisti.filter(a => a.arrivato === false).sort((a, b) => String(a.data).localeCompare(String(b.data)));
  const ric = ricontatti();
  const compleanni = clienti.map(c => ({ c, p: prossimoCompleanno(c.compleanno) })).filter(x => x.p && x.p.giorni <= 7 && x.c.auguriFatti !== x.p.data).sort((a, b) => a.p.giorni - b.p.giorni);
  const mese = riepilogo(acquisti, vendite, oggi().slice(0, 7));

  let h = bannerBackup() + bannerSoglia();
  h += `<div class="tiles">
    <button class="tile c-orange" data-go="sec-consegne"><div class="t-ico"></div><div class="t-val">${consegne.length}</div><div class="t-lbl">da consegnare</div></button>
    <button class="tile c-pink" data-go="sec-incassi"><div class="t-ico"></div><div class="t-val num">${euro(totIncassi)}</div><div class="t-lbl">da incassare</div></button>
    <button class="tile c-blue" data-go="sec-ordinare"><div class="t-ico"></div><div class="t-val">${richieste.length}</div><div class="t-lbl">da ordinare</div></button>
    <button class="tile c-purple" data-go="sec-arrivo"><div class="t-ico"></div><div class="t-val">${inArrivo.length}</div><div class="t-lbl">in arrivo</div></button>
  </div>
  ${htmlLivello(oggi(), true)}
  <button class="tile c-green wide-tile" data-view-go="soldi"><span>Guadagno di ${new Date().toLocaleDateString("it-IT", { month: "long" })}</span><b class="num">${euro(mese.guadagno)}</b></button>`;

  if (compleanni.length) {
    h += `<div class="section"><h2>Compleanni</h2><span class="count c-pink">${compleanni.length}</span></div>`;
    for (const { c, p } of compleanni) {
      const quando = p.giorni === 0 ? "<b>Oggi!</b>" : p.giorni === 1 ? "Domani" : `Tra ${p.giorni} giorni · ${new Date(p.data + "T00:00").toLocaleDateString("it-IT", { weekday: "long", day: "numeric", month: "long" })}`;
      h += `<div class="card b-pink compleanno"><div class="who">${avatar(c.nome)}<div><h3>${esc(c.nome)}</h3><div class="sub">${quando}</div></div></div>
        <div class="actions"><button class="wa" data-auguri="${c.id}">Fai gli auguri</button><button class="c-pink" data-auguri-fatti="${c.id}">✓ Fatti</button></div></div>`;
    }
  }
  if (richieste.length) {
    h += `<div class="section" id="sec-ordinare"><h2>Da ordinare</h2><span class="count c-blue">${richieste.length}</span></div>
      <div class="card b-blue">${perCliente(richieste, x => clienteDi(x.v)).map(([, l]) => `<div class="money-row"><span><b>${esc(nomeVendita(l[0].v))}</b>: ${esc(elencoRighe(l.map(x => x.r)))}</span></div>`).join("")}
      <div class="actions"><button class="primary" id="fai-ordine">Fai l'ordine a Yves Rocher</button></div></div>`;
  }
  if (inArrivo.length) {
    h += `<div class="section" id="sec-arrivo"><h2>In arrivo</h2><span class="count c-purple">${inArrivo.length}</span></div>`;
    for (const a of inArrivo) {
      h += `<div class="card b-purple"><div class="row"><div><h3>Ordine del ${dataLunga(a.data)}${a.numeroOrdine ? ` · n° ${esc(a.numeroOrdine)}` : ""}</h3>
          <div class="sub">${plurale((a.prodotti || []).length, "prodotto", "prodotti")} · ${euro(totaleAcquisto(a))}</div></div>
          <span class="badge c-purple" style="margin:0">${plurale(giorniDa(a.data), "giorno", "giorni")}</span></div>
        <div class="actions"><button class="c-purple" data-arrivato="${a.id}">È arrivato</button></div></div>`;
    }
  }
  const senzaFattura = acquisti.filter(fatturaInAttesa);
  if (senzaFattura.length) {
    h += `<div class="section"><h2>Fatture da segnare</h2><span class="count c-gold">${senzaFattura.length}</span></div>`;
    for (const a of senzaFattura) h += `<div class="card b-gold tap" data-apri-acq="${a.id}"><div class="row"><div><h3>Ordine del ${dataLunga(a.data)}${a.numeroOrdine ? ` · n° ${esc(a.numeroOrdine)}` : ""}</h3>
        <div class="sub">Totale stimato ${euro(totaleAcquisto(a))}: quando arriva la fattura, scrivi il totale vero</div></div><span class="muted">›</span></div></div>`;
  }
  if (consegne.length) {
    h += `<div class="section" id="sec-consegne"><h2>Da consegnare</h2><span class="count c-orange">${consegne.length}</span></div>`;
    consegne.forEach(([k, l], i) => {
      const v0 = l[0].v, c = clienti.find(x => x.id === v0.clienteId);
      h += `<div class="card b-orange"><div class="who">${avatarVendita(v0)}<div><h3>${esc(nomeVendita(v0))}</h3>
          <div class="sub">${plurale(l.length, "prodotto", "prodotti")}</div></div></div>
        <div class="what">${esc(elencoRighe(l.map(x => x.r)))}</div>
        <div class="actions"><button class="c-orange" data-consegna="${i}">✓ ${isMia(v0) ? "Ce l'ho" : "Consegnato"}</button>
          ${c ? `<button class="wa" data-wa-consegna="${i}">Avvisala</button>` : ""}</div></div>`;
    });
  }
  if (incassi.length) {
    h += `<div class="section" id="sec-incassi"><h2>Devono pagarti</h2><span class="count c-pink">${euro(totIncassi)}</span></div>`;
    incassi.forEach(([k, l], i) => {
      const v0 = l[0].v, c = clienti.find(x => x.id === v0.clienteId);
      h += `<div class="card b-pink"><div class="row"><div class="who">${avatarVendita(v0)}<div><h3>${esc(nomeVendita(v0))}</h3>
          <div class="sub">${esc(elencoRighe(l.flatMap(x => x.v.righe || [])))}</div></div></div><div class="amount num" style="color:var(--pink)">${euro(somma(l, x => x.c.totale))}</div></div>
        <div class="actions"><button class="c-pink" data-paga="${i}">✓ Ha pagato</button>
          ${c ? `<button class="wa" data-wa-paga="${i}">Ricordaglielo</button>` : ""}</div></div>`;
    });
  }
  if (ric.length) {
    h += `<div class="section" id="sec-ric"><h2>Da sentire</h2><span class="count c-purple">${ric.length}</span></div>
      <p class="section-hint">Clienti che non comprano da un po', o con un prodotto che sta finendo.</p>`;
    ric.forEach((x, i) => {
      h += `<div class="card b-purple"><div class="who">${avatar(x.cliente.nome)}<div><h3>${esc(x.cliente.nome)}</h3>
          <div class="sub">${x.tipo === "riacquisto" ? `Sta finendo: ${esc(x.prodotti)}` : `Ultimo acquisto ${x.giorni} giorni fa`}</div></div></div>
        <div class="actions"><button class="wa" data-ric="${i}">Scrivile</button><button class="c-purple" data-ricfatto="${x.cliente.id}">✓ Sentita</button></div></div>`;
    });
  }
  if (!richieste.length && !inArrivo.length && !consegne.length && !incassi.length && !ric.length && !compleanni.length)
    h += `<div class="empty"><div class="e-ico"></div><b>Tutto in ordine!</b><br>Niente da consegnare, ordinare o incassare.</div>`;
  $("#view").innerHTML = h;

  $$("[data-go]").forEach(b => b.addEventListener("click", () => $("#" + b.dataset.go)?.scrollIntoView({ behavior: "smooth", block: "start" })));
  $$("[data-view-go]").forEach(b => b.addEventListener("click", () => vai(b.dataset.viewGo)));
  $("#fai-ordine")?.addEventListener("click", () => apriAcquisto(null, { richieste: true }));
  $("#banner-backup")?.addEventListener("click", scaricaBackup);
  $$("[data-apri-acq]").forEach(b => b.addEventListener("click", () => apriAcquisto(acquisti.find(x => x.id === b.dataset.apriAcq))));
  $$("[data-arrivato]").forEach(b => b.addEventListener("click", async () => {
    const a = acquistoDi(b.dataset.arrivato);
    await scriviConAnnulla([{ ref: refAcquisto(a.id), prima: senzaId(a), dopo: { ...senzaId(a), arrivato: true, arrivatoIl: oggi() } }], "Arrivato! I prodotti sono pronti da consegnare");
  }));
  $$("[data-consegna]").forEach(b => b.addEventListener("click", async () => {
    const [, l] = consegne[+b.dataset.consegna];
    const perVendita = perCliente(l, x => x.v.id);
    const mod = perVendita.map(([, xs]) => { const v = xs[0].v, ids = new Set(xs.map(x => x.r.id));
      return { ref: refVendita(v.id), prima: senzaId(v), dopo: { ...senzaId(v), righe: v.righe.map(r => ids.has(r.id) ? { ...r, consegnato: true } : r) } }; });
    await scriviConAnnulla(mod, `${nomeVendita(l[0].v)}: consegnato`);
  }));
  $$("[data-paga]").forEach(b => b.addEventListener("click", async () => {
    const [, l] = incassi[+b.dataset.paga];
    const mod = l.map(x => ({ ref: refVendita(x.v.id), prima: senzaId(x.v), dopo: { ...senzaId(x.v), pagato: true, pagatoIl: oggi() } }));
    await scriviConAnnulla(mod, `${nomeVendita(l[0].v)}: ${euro(somma(l, x => x.c.totale))} incassati`);
  }));
  $$("[data-wa-consegna]").forEach(b => b.addEventListener("click", () => {
    const [, l] = consegne[+b.dataset.waConsegna]; const c = clienti.find(x => x.id === l[0].v.clienteId);
    apriWhatsApp(c, msgConsegna(c, l.map(x => x.r)));
  }));
  $$("[data-wa-paga]").forEach(b => b.addEventListener("click", () => {
    const [, l] = incassi[+b.dataset.waPaga]; const c = clienti.find(x => x.id === l[0].v.clienteId);
    apriWhatsApp(c, msgPagamento(c, somma(l, x => x.c.totale), l.flatMap(x => x.v.righe || [])));
  }));
  $$("[data-ric]").forEach(b => b.addEventListener("click", () => { const x = ric[+b.dataset.ric]; apriWhatsApp(x.cliente, msgRicontatto(x)); }));
  $$("[data-ricfatto]").forEach(b => b.addEventListener("click", async () => {
    const c = clienti.find(x => x.id === b.dataset.ricfatto); const prima = c.ultimoContatto || null;
    inBackground(setDoc(doc(col("clienti"), c.id), { ultimoContatto: oggi() }, { merge: true }));
    avviso(`${c.nome}: sentita`, () => setDoc(doc(col("clienti"), c.id), { ultimoContatto: prima }, { merge: true }));
  }));
  $$("[data-auguri]").forEach(b => b.addEventListener("click", () => { const c = clienti.find(x => x.id === b.dataset.auguri); apriWhatsApp(c, msgAuguri(c)); }));
  $$("[data-auguri-fatti]").forEach(b => b.addEventListener("click", async () => {
    const c = clienti.find(x => x.id === b.dataset.auguriFatti); const p = prossimoCompleanno(c.compleanno); const prima = c.auguriFatti || null;
    inBackground(setDoc(doc(col("clienti"), c.id), { auguriFatti: p.data }, { merge: true }));
    avviso(`Auguri a ${primoNome(c)} fatti`, () => setDoc(doc(col("clienti"), c.id), { auguriFatti: prima }, { merge: true }));
  }));
}

// =====================================================================
// OMAGGI (dentro Acquisti)
// =====================================================================
function htmlOmaggi() {
  const g = giacenzaOmaggi(ordiniPerOmaggi(), movimenti);
  const restano = somma(g, v => Math.max(0, v.giacenza)), arrivati = somma(g, v => v.ricevuti + Math.max(0, v.rettifiche)), regalati = somma(g, v => v.dati + Math.max(0, -v.rettifiche));
  const daConvertire = acquisti.filter(a => a.omaggiNote && !(a.omaggiRicevuti || []).length && parseOmaggi(a.omaggiNote).length);
  const listaOm = (arr) => arr.map(x => `<span class="gift-pill">${x.qta > 1 ? `<b>${x.qta}×</b> ` : ""}${esc(x.nome)}</span>`).join("");
  let h = daConvertire.length ? `<div class="card b-gold" style="background:var(--gold-soft)"><h3>Omaggi del vecchio file</h3>
      <div class="sub" style="color:var(--text)">In ${plurale(daConvertire.length, "ordine", "ordini")} gli omaggi sono solo scritti come testo e non vengono contati.</div>
      <div class="actions"><button class="primary" id="converti-omaggi">Trasformali in omaggi veri</button></div></div>` : "";
  h += `<div class="tiles tiles3">
      <div class="tile c-gold"><div class="t-ico"></div><div class="t-val">${restano}</div><div class="t-lbl">ti restano</div></div>
      <div class="tile c-green"><div class="t-ico"></div><div class="t-val">${arrivati}</div><div class="t-lbl">arrivati</div></div>
      <div class="tile c-pink"><div class="t-ico"></div><div class="t-val">${regalati}</div><div class="t-lbl">regalati</div></div></div>
    <div class="segmented"><button data-vo="ordini" class="${vistaOmaggi === "ordini" ? "on" : ""}">Cronologia</button>
      <button data-vo="omaggi" class="${vistaOmaggi === "omaggi" ? "on" : ""}">Per omaggio</button></div>`;
  if (!g.length && !daConvertire.length) return h + `<div class="empty"><div class="e-ico"></div><b>Nessun omaggio ancora</b><br>
    Quelli arrivati li segni nell'ordine a Yves Rocher; quelli regalati nell'ordine della cliente.</div>`;
  if (vistaOmaggi === "ordini") {
    const eventi = [
      ...acquisti.filter(a => (a.omaggiRicevuti || []).length || a.omaggiNote).map(a => ({ data: a.data, html: `<div class="card b-gold tap" data-om-acq="${a.id}">
        <div class="row"><b>Arrivati con l'ordine del ${dataLunga(a.data)}</b><span class="muted">›</span></div>
        <div style="margin-top:8px">${listaOm(a.omaggiRicevuti || [])}</div>${a.omaggiNote ? `<div class="hint">Dal vecchio file: ${esc(a.omaggiNote)}</div>` : ""}</div>` })),
      ...vendite.filter(v => (v.omaggiDati || []).length || v.omaggioVecchio).map(v => ({ data: v.data, html: `<div class="card b-pink tap" data-om-ven="${v.id}">
        <div class="row"><b>Regalati a ${esc(nomeVendita(v))} · ${dataLunga(v.data)}</b><span class="muted">›</span></div>
        <div style="margin-top:8px">${listaOm(v.omaggiDati || [])}</div>${v.omaggioVecchio ? `<div class="hint">Dal vecchio file: ${esc(v.omaggioVecchio)}</div>` : ""}</div>` })),
      ...movimenti.map(m => ({ data: m.data, html: `<div class="card"><div class="row"><span>A mano · ${dataLunga(m.data)} · ${esc(m.nome)}</span>
        <span><b class="num" style="color:${m.qta > 0 ? "var(--green)" : "var(--pink)"}">${m.qta > 0 ? "+" : ""}${m.qta}</b>
        <button class="x-mini" data-delmov="${m.id}" aria-label="Elimina">×</button></span></div></div>` }))
    ].sort((a, b) => String(b.data).localeCompare(String(a.data)));
    h += eventi.map(e => e.html).join("");
  } else {
    for (const v of g) {
      h += `<div class="card b-gold"><div class="gift">
        <div class="g-n"><h3>${esc(v.nome)}</h3><div class="sub">arrivati ${v.ricevuti + Math.max(0, v.rettifiche)} · regalati ${v.dati + Math.max(0, -v.rettifiche)}</div></div>
        <div class="g-q" style="color:${v.giacenza < 0 ? "var(--red)" : "var(--gold)"}">${v.giacenza}</div>
        <div class="g-b"><button class="c-pink" data-mov="${esc(v.nome)}" data-q="-1" aria-label="Uno in meno">−</button>
          <button class="c-green" data-mov="${esc(v.nome)}" data-q="1" aria-label="Uno in più">＋</button></div></div>
        ${v.giacenza < 0 ? `<div class="hint" style="color:var(--red)">Ne risultano regalati più di quelli arrivati: forse manca un arrivo in un ordine.</div>` : ""}
        ${v.giacenza > 0 ? `<button class="link link-piccolo" data-om-vendi="${esc(v.nome)}">Lo vendi? Mettilo in magazzino</button>` : ""}
        <details class="storia"><summary>Da dove arrivano e a chi sono andati</summary>${v.eventi.map(evento).join("")}</details></div>`;
    }
  }
  return h;
}
const ID_OMAGGI_VENDITA = "omaggi-in-vendita";
// Un omaggio che si rivende: esce dagli omaggi ed entra in magazzino come regalo di Yves Rocher (costo 0)
function omaggioInMagazzino(nome, poiVendi) {
  const v = giacenzaOmaggi(ordiniPerOmaggi(), movimenti).find(x => chiave(x.nome) === chiave(nome)); if (!v || v.giacenza <= 0) return;
  let quanti = 1;
  sheetChiudi = null;
  const disegna = () => {
    $("#sheet-body").innerHTML = testataSheet("Vendi un omaggio", false) + `
      <div class="sh-main"><div class="question">${esc(v.nome)}</div>
        <p class="q-hint">${poiVendi ? "Non ti costa nulla: quello che incassi è tutto guadagno." : "Esce dagli omaggi ed entra in magazzino come regalo di Yves Rocher: non ti costa nulla, quello che incassi è tutto guadagno."}</p>
        <div class="yesno"><div class="yn-q">${poiVendi ? "Quanti ne vendi?" : "Quanti?"}</div><div class="stepper"><button data-oq="-1">−</button><b>${quanti}</b><button data-oq="1">＋</button></div>
          <div class="hint">Ne hai ${v.giacenza} tra gli omaggi.</div>
          <label>Lo vendi a (uno)</label><input id="om-prezzo" inputmode="decimal" value="${esc(inIt(voceCatalogo(v.nome)?.prezzo ?? ""))}" placeholder="€"></div></div>
      <div class="sh-foot"><button class="big primary" id="om-ok">${poiVendi ? "Avanti: a chi lo vendi?" : "Metti in magazzino"}</button></div>`;
    $("#sh-back").addEventListener("click", () => chiudiSheet());
    $$("[data-oq]").forEach(b => b.addEventListener("click", () => { const pr = $("#om-prezzo").value; quanti = Math.min(v.giacenza, Math.max(1, quanti + Number(b.dataset.oq))); disegna(); $("#om-prezzo").value = pr; }));
    $("#om-ok").addEventListener("click", salva);
  };
  async function salva() {
    const prezzo = numIt($("#om-prezzo").value);
    const arrivati = acquisti.filter(a => a.arrivato !== false);
    // l'ordine con cui è arrivato (il più recente); se l'avevi aggiunto a mano, l'ordine arrivato più recente
    const conOmaggio = arrivati.find(a => (a.omaggiRicevuti || []).some(x => chiave(x.nome) === chiave(v.nome) && Number(x.qta) > 0));
    // se l'omaggio non viene da un ordine, va in un "ordine" tecnico a costo 0 dedicato agli omaggi in vendita (non cambia le spese)
    const a = conOmaggio || acquisti.find(x => x.id === ID_OMAGGI_VENDITA) ||
      { id: ID_OMAGGI_VENDITA, data: oggi(), arrivato: true, spedizione: 0, prodotti: [], numeroOrdine: "", omaggiRicevuti: [], nota: "Omaggi messi in vendita" };
    const esiste = acquisti.some(x => x.id === a.id);
    const nuovo = structuredClone(senzaId(a)), mod = [];
    let resto = quanti;
    if (conOmaggio) nuovo.omaggiRicevuti = (nuovo.omaggiRicevuti || []).map(x => {
      if (resto <= 0 || chiave(x.nome) !== chiave(v.nome)) return x;
      const tolgo = Math.min(resto, Number(x.qta) || 0); resto -= tolgo; return { ...x, qta: (Number(x.qta) || 0) - tolgo };
    }).filter(x => Number(x.qta) > 0);
    if (resto > 0) { const ref = doc(col("movimentiOmaggi")); mod.push({ ref, prima: null, dopo: { nome: v.nome, qta: -resto, data: oggi(), nota: "messo in magazzino per venderlo" } }); }
    nuovo.prodotti = [...(nuovo.prodotti || []), { id: nuovoId(), nome: v.nome, qta: quanti, costo: 0, regalo: true, daOmaggio: true, tipoAcquisto: "singolo", codice: "", ...(prezzo ? { prezzo } : {}) }];
    mod.unshift({ ref: refAcquisto(a.id), prima: esiste ? senzaId(a) : null, dopo: nuovo });
    await scriviConAnnulla(mod, `${v.nome}: ${quanti === 1 ? "messo" : quanti + " messi"} in magazzino`);
    if (prezzo && !voceCatalogo(v.nome)?.prezzo) inBackground(setDoc(doc(col("catalogo"), slug(v.nome)), { nome: v.nome, prezzo }, { merge: true }));
    chiudiSheet(true);
    if (poiVendi) setTimeout(() => { const g = magazzino(acquisti, vendite).find(x => chiave(x.nome) === chiave(v.nome)); if (g) apriVendita(null, { prodotto: g }); }, 450);
  }
  disegna(); apriSheet();
}
function evento(e) {
  const quando = dataLunga(e.data);
  if (e.tipo === "arrivati") return `<div class="evento"><span class="ev-ico c-green"></span><div><b>${e.qta} arrivati</b> con l'ordine del ${quando}</div></div>`;
  if (e.tipo === "regalati") return `<div class="evento"><span class="ev-ico c-pink"></span><div><b>${e.qta} a ${esc(nomeClienteId(e.clienteId, vendite.find(v => v.id === e.ordineId)))}</b> · ${quando}</div></div>`;
  return `<div class="evento"><span class="ev-ico c-gold"></span><div><b>${e.qta > 0 ? "+" : ""}${e.qta} a mano</b> · ${quando}</div></div>`;
}
function collegaVistaOmaggi() {
  $$("[data-vo]").forEach(b => b.addEventListener("click", () => { vistaOmaggi = b.dataset.vo; render(); }));
  $$("[data-om-acq]").forEach(el => el.addEventListener("click", () => apriAcquisto(acquistoDi(el.dataset.omAcq))));
  $$("[data-om-ven]").forEach(el => el.addEventListener("click", () => apriVendita(vendite.find(v => v.id === el.dataset.omVen))));
  $$("[data-mov]").forEach(b => b.addEventListener("click", async () => {
    const ref = doc(col("movimentiOmaggi")); inBackground(setDoc(ref, { nome: b.dataset.mov, qta: Number(b.dataset.q), data: oggi(), nota: "" }));
    avviso(`${b.dataset.mov}: ${b.dataset.q > 0 ? "uno in più" : "uno in meno"}`, () => deleteDoc(ref));
  }));
  $$("[data-om-vendi]").forEach(b => b.addEventListener("click", () => omaggioInMagazzino(b.dataset.omVendi)));
  $$("[data-delmov]").forEach(b => b.addEventListener("click", async () => {
    const m = movimenti.find(x => x.id === b.dataset.delmov);
    await scriviConAnnulla([{ ref: doc(col("movimentiOmaggi"), m.id), prima: senzaId(m), dopo: null }], "Tolto");
  }));
  $("#converti-omaggi")?.addEventListener("click", async () => {
    const lista = acquisti.filter(a => a.omaggiNote && !(a.omaggiRicevuti || []).length && parseOmaggi(a.omaggiNote).length);
    const tot = somma(lista, a => somma(parseOmaggi(a.omaggiNote), x => x.qta));
    if (!confirm(`Trasformo ${tot} omaggi scritti nel vecchio file in omaggi arrivati con i rispettivi ordini. Continuo?`)) return;
    await scriviConAnnulla(lista.map(a => ({ ref: refAcquisto(a.id), prima: senzaId(a),
      dopo: { ...senzaId(a), omaggiRicevuti: parseOmaggi(a.omaggiNote), omaggiNote: "", omaggiNoteOriginale: a.omaggiNote } })), `${tot} omaggi aggiunti`);
  });
}
function apriNuovoOmaggio() {
  sheetChiudi = null;
  $("#sheet-body").innerHTML = testataSheet("Nuovo omaggio", false) + `
    <div class="sh-main"><div class="question">Che omaggio ti è arrivato?</div>
      <p class="q-hint">Per campioncini e regali arrivati fuori da un ordine.</p>
      <label>Nome</label><input id="no-nome" list="dl-omaggi" placeholder="Es. campioncini crema" autocomplete="off">
      <label>Quanti?</label><input id="no-qta" class="money" inputmode="numeric" value="1"></div>
    <div class="sh-foot"><button class="big primary" id="no-ok">✓ Aggiungi</button></div>`;
  $("#sh-back").addEventListener("click", () => chiudiSheet());
  $("#no-ok").addEventListener("click", async () => {
    const nome = $("#no-nome").value.trim(); if (!nome) return $("#no-nome").focus();
    inBackground(addDoc(col("movimentiOmaggi"), { nome, qta: Math.max(1, parseInt($("#no-qta").value) || 1), data: oggi(), nota: "" }));
    chiudiSheet(true); avviso("Omaggio aggiunto");
  });
  apriSheet();
}

// =====================================================================
// CLIENTI
// =====================================================================
function renderClienti() {
  const indice = indiceProdotti(acquisti);
  const camp = impostazioni.campagna;
  let h = `<button class="tile c-purple campagna-btn" id="apri-campagna"><div class="row"><div>
      <div class="t-lbl" style="font-size:17px">Scrivi a tutte le clienti</div>
      <div style="font-size:14px;font-weight:500;opacity:.85">${camp ? `Messaggio in corso: inviato a ${(camp.inviati || []).length}` : "Nuovo catalogo, promozioni, ordine in partenza"}</div></div>
      <span style="font-size:24px">›</span></div></button>`;
  if (!clienti.length) { $("#view").innerHTML = h + `<div class="empty"><div class="e-ico"></div><b>Nessuna cliente</b><br>Si aggiungono da sole quando segni un ordine.</div>`; $("#apri-campagna").addEventListener("click", () => apriCampagna()); return; }
  h += `<input type="search" id="cerca" class="search" placeholder="Cerca una cliente" value="${esc(cercaClienti)}">`;
  const filtrate = clienti.filter(c => !cercaClienti || chiave(c.nome).includes(chiave(cercaClienti)));
  for (const c of filtrate) {
    const sue = venditeCliente(c);
    const deve = somma(sue.filter(v => v.clienteId === c.id && !v.pagato), v => calcolaVendita(v, indice).totale);
    const ultimo = sue.map(v => v.data).filter(Boolean).sort().pop();
    h += `<div class="card tap" data-cli="${c.id}"><div class="row"><div class="who">${avatar(c.nome)}<div><h3>${esc(c.nome)}</h3>
      <div class="sub">${ultimo ? `Ultimo acquisto: ${dataLunga(ultimo)}` : "Nessun acquisto"}${c.compleanno ? ` · compleanno ${compleannoTesto(c.compleanno)}` : ""}</div></div></div>
      ${deve ? `<span class="badge c-pink num" style="margin:0">deve ${euro(deve)}</span>` : ""}</div></div>`;
  }
  if (!filtrate.length) h += `<div class="empty">Nessuna cliente con questo nome.</div>`;
  $("#view").innerHTML = h;
  $("#cerca").addEventListener("input", (e) => { cercaClienti = e.target.value; const pos = e.target.selectionStart; renderClienti(); const i = $("#cerca"); i.focus(); i.setSelectionRange(pos, pos); });
  $$("[data-cli]").forEach(el => el.addEventListener("click", () => apriCliente(clienti.find(c => c.id === el.dataset.cli))));
  $("#apri-campagna").addEventListener("click", () => apriCampagna());
}

function apriCliente(c) {
  const indice = indiceProdotti(acquisti);
  const sue = c ? venditeCliente(c).sort((a, b) => String(b.data).localeCompare(String(a.data))) : [];
  const proprie = sue.filter(v => v.clienteId === c?.id);
  const speso = somma(proprie, v => calcolaVendita(v, indice).totale);
  const nonPagate = proprie.filter(v => !v.pagato);
  const daPagare = somma(nonPagate, v => calcolaVendita(v, indice).totale);
  const daConsegnare = proprie.flatMap(v => (v.righe || []).filter(r => !r.consegnato && !rigaDaOrdinare(r) && rigaArrivata(r)));
  const [cm, cg] = (c?.compleanno || "-").split("-");
  sheetChiudi = null;
  $("#sheet-body").innerHTML = testataSheet(c ? "Cliente" : "Nuova cliente", false) + `
    <div class="sh-main">
      ${c ? `<div style="text-align:center;margin:6px 0 16px">
          <div class="avatar ${coloreDi(c.nome)}" style="width:76px;height:76px;font-size:30px;margin:0 auto">${esc(iniziali(c.nome))}</div>
          <div class="question" style="margin-top:8px">${esc(c.nome)}</div>${c.compleanno ? `<div class="muted">Compleanno: ${compleannoTesto(c.compleanno)}</div>` : ""}</div>
        <div class="tiles">
          <div class="tile c-blue"><div class="t-ico"></div><div class="t-val num">${euro(speso)}</div><div class="t-lbl">spesi in totale</div></div>
          <div class="tile ${daPagare ? "c-pink" : "c-green"}"><div class="t-ico"></div><div class="t-val num">${euro(daPagare)}</div><div class="t-lbl">da pagare</div></div></div>
        <div class="stack" style="margin:12px 0 4px">
          <button class="primary" id="c-nuova-vendita">Nuovo ordine per lei</button>
          ${daConsegnare.length ? `<button class="wa" id="wa-consegna">Avvisala che è arrivato</button>` : ""}
          ${daPagare ? `<button class="wa" id="wa-paga">Ricordale il pagamento</button>` : ""}
          <button class="wa" id="wa-libero">Scrivile su WhatsApp</button>
          ${c.telefono ? `<a href="tel:${esc(c.telefono.replace(/\s/g, ""))}" style="text-decoration:none"><button class="c-blue" style="width:100%;text-align:left">Chiamala</button></a>` : ""}
        </div>` : `<div class="question">Nuova cliente</div>`}
      <div class="yesno" style="margin-top:14px">
        <label style="margin-top:0">Nome</label><input id="c-nome" value="${esc(c?.nome)}" placeholder="Es. Giulia Rossi">
        <label>Cellulare (per WhatsApp)</label><input id="c-tel" type="tel" value="${esc(c?.telefono)}" placeholder="333 1234567">
        <label>Compleanno (facoltativo)</label>
        <div class="grid-compleanno"><select id="c-giorno"><option value="">Giorno</option>${Array.from({ length: 31 }, (_, i) => { const x = String(i + 1).padStart(2, "0"); return `<option value="${x}" ${cg === x ? "selected" : ""}>${i + 1}</option>`; }).join("")}</select>
          <select id="c-mese"><option value="">Mese</option>${MESI.map((nm, i) => { const x = String(i + 1).padStart(2, "0"); return `<option value="${x}" ${cm === x ? "selected" : ""}>${nm}</option>`; }).join("")}</select></div>
        <label>Note (tipo di pelle, gusti…)</label><textarea id="c-note">${esc(c?.note)}</textarea></div>
      ${sue.length ? `<div class="section"><h2>Acquisti</h2></div>${sue.map(v => { const cv = calcolaVendita(v, indice); return `<div class="card tap" data-sua="${v.id}" style="padding:12px 16px">
        <div class="row"><b>${dataLunga(v.data)}</b><span class="num">${v.clienteId === STORICO ? "ordine di gruppo" : euro(cv.totale)}</span></div>
        <div class="sub">${esc(elencoRighe(v.righe || []))}</div>
        ${v.clienteId !== STORICO && !v.pagato ? `<span class="badge c-pink">da pagare</span>` : ""}</div>`; }).join("")}` : ""}
      ${c && !proprie.length ? `<button class="danger" id="c-del" style="width:100%;margin-top:10px">Elimina cliente</button>` : ""}
    </div>
    <div class="sh-foot"><button class="big primary" id="c-save">✓ Salva</button></div>`;
  const corrente = () => ({ ...c, nome: $("#c-nome").value.trim(), telefono: $("#c-tel").value.trim() });
  $("#sh-back").addEventListener("click", () => chiudiSheet());
  $("#c-nuova-vendita")?.addEventListener("click", () => apriVendita(null, { clienteId: c.id }));
  $("#wa-consegna")?.addEventListener("click", () => apriWhatsApp(corrente(), msgConsegna(corrente(), daConsegnare)));
  $("#wa-paga")?.addEventListener("click", () => apriWhatsApp(corrente(), msgPagamento(corrente(), daPagare, nonPagate.flatMap(v => v.righe || []))));
  $("#wa-libero")?.addEventListener("click", () => apriWhatsApp(corrente(), componi("libero", { nome: primoNome(corrente()) })));
  $$("[data-sua]").forEach(el => el.addEventListener("click", () => apriVendita(vendite.find(v => v.id === el.dataset.sua))));
  $("#c-save").addEventListener("click", async () => {
    const nome = $("#c-nome").value.trim(); if (!nome) return $("#c-nome").focus();
    const g = $("#c-giorno").value, m = $("#c-mese").value;
    if ((g && !m) || (!g && m)) { avviso("Per il compleanno scegli sia il giorno sia il mese"); return; }
    const dati = { nome, telefono: $("#c-tel").value.trim(), note: $("#c-note").value, compleanno: g && m ? `${m}-${g}` : null };
    if (c) inBackground(setDoc(doc(col("clienti"), c.id), dati, { merge: true })); else inBackground(addDoc(col("clienti"), dati));
    chiudiSheet(true); avviso("✓ Salvato");
  });
  $("#c-del")?.addEventListener("click", async () => {
    if (!confirm(`Eliminare ${c.nome}?`)) return;
    await scriviConAnnulla([{ ref: doc(col("clienti"), c.id), prima: senzaId(c), dopo: null }], "Cliente eliminata");
    chiudiSheet(true);
  });
  apriSheet();
}

// ---------- Messaggio a tutte le clienti ----------
const MODELLI_CAMPAGNA = [["catalogo", "Nuovo catalogo"], ["promozioni", "Promozioni"], ["ordine", "Sto per ordinare"], ["libero", "Scrivo io"]];
function apriCampagna() {
  let camp = impostazioni.campagna ? structuredClone(impostazioni.campagna) : null;
  let bozza = camp?.testo || testoMessaggio("catalogo");
  let solo6mesi = camp?.solo6mesi || false;
  sheetChiudi = null;
  const salvaCamp = (dati) => setDoc(docImpostazioni(), { campagna: dati }, { merge: true });
  const destinatarie = () => {
    const limite = new Date(Date.parse(oggi() + "T00:00Z") - 183 * 86400000).toISOString().slice(0, 10);
    return clienti.filter(c => !solo6mesi || venditeCliente(c).some(v => (v.data || "") >= limite));
  };
  function schermataTesto() {
    $("#sheet-body").innerHTML = testataSheet("Scrivi a tutte", false) + `
      <div class="sh-main"><div class="question">Cosa vuoi scrivere?</div>
        <p class="q-hint">Scegli un messaggio pronto e modificalo come vuoi. Dove c'è <b>{nome}</b> metto il nome di ogni cliente.</p>
        <div class="chips small-chips" style="margin-bottom:12px">${MODELLI_CAMPAGNA.map(([k, t]) => `<button class="chip" data-modello="${k}">${t}</button>`).join("")}</div>
        <textarea id="camp-testo" style="min-height:150px">${esc(bozza)}</textarea>
        <div class="yesno" style="margin-top:14px"><div class="yn-q">A chi?</div><div class="chips">
          <button class="chip ${!solo6mesi ? "sel" : ""}" data-chi6="0">Tutte</button>
          <button class="chip ${solo6mesi ? "sel" : ""}" data-chi6="1">Chi ha comprato negli ultimi 6 mesi</button></div></div></div>
      <div class="sh-foot"><button class="big primary" id="camp-avanti">Avanti →</button></div>`;
    $("#sh-back").addEventListener("click", () => chiudiSheet());
    $$("[data-modello]").forEach(b => b.addEventListener("click", () => { bozza = testoMessaggio(b.dataset.modello); $("#camp-testo").value = bozza; }));
    $("#camp-testo").addEventListener("input", (e) => { bozza = e.target.value; });
    $$("[data-chi6]").forEach(b => b.addEventListener("click", () => { solo6mesi = b.dataset.chi6 === "1"; schermataTesto(); }));
    $("#camp-avanti").addEventListener("click", async () => {
      if (!bozza.trim()) return $("#camp-testo").focus();
      camp = { testo: bozza, solo6mesi, creata: camp?.creata || oggi(), inviati: camp && camp.testo === bozza ? camp.inviati || [] : [] };
      await salvaCamp(camp); schermataInvio();
    });
  }
  function schermataInvio() {
    const lista = destinatarie();
    const conNumero = lista.filter(c => c.telefono), senza = lista.filter(c => !c.telefono);
    const fatti = conNumero.filter(c => camp.inviati.includes(c.id)).length;
    $("#sheet-body").innerHTML = testataSheet("Scrivi a tutte", false) + `
      <div class="sh-main"><div class="question">Inviato a ${fatti} di ${conNumero.length}</div>
        <div class="progress"><span style="width:${conNumero.length ? Math.round(fatti / conNumero.length * 100) : 0}%"></span></div>
        <p class="q-hint" style="margin-top:12px">Tocca “Invia”: si apre WhatsApp con il messaggio pronto. Premi invia lì e torna qui per la prossima.</p>
        <div class="card" style="background:var(--wa-soft);color:var(--text);font-size:15px">${esc(camp.testo.replaceAll("{nome}", primoNome(conNumero[0] || { nome: "Giulia" })))}</div>
        ${conNumero.map(c => { const ok = camp.inviati.includes(c.id); return `<div class="item invio ${ok ? "ok" : ""}">${avatar(c.nome)}<div class="i-name"><b>${esc(c.nome)}</b></div>
          <button class="${ok ? "c-green" : "wa"} pill" data-invia="${c.id}">${ok ? "✓ Inviato" : "Invia"}</button></div>`; }).join("")}
        ${senza.length ? `<div class="section"><h2>Senza numero</h2><span class="count c-gold">${senza.length}</span></div>
          <p class="section-hint">Aggiungi il cellulare dalla scheda cliente per poterle scrivere.</p>
          <div class="chips small-chips">${senza.map(c => `<span class="chip" style="box-shadow:none;opacity:.75">${esc(c.nome)}</span>`).join("")}</div>` : ""}
        <div class="stack" style="margin-top:20px"><button id="camp-modifica">Cambia il messaggio</button>
          <button id="camp-fine" class="danger" style="text-align:center">✓ Ho finito, chiudi questo messaggio</button></div></div>`;
    $("#sh-back").addEventListener("click", () => chiudiSheet());
    $$("[data-invia]").forEach(b => b.addEventListener("click", async () => {
      const c = clienti.find(x => x.id === b.dataset.invia);
      window.open(linkWhatsApp(c.telefono, camp.testo.replaceAll("{nome}", primoNome(c))), "_blank");
      if (!camp.inviati.includes(c.id)) { camp.inviati = [...camp.inviati, c.id]; await salvaCamp(camp); }
      mantieniScroll(schermataInvio);
    }));
    $("#camp-modifica").addEventListener("click", () => { bozza = camp.testo; schermataTesto(); });
    $("#camp-fine").addEventListener("click", async () => {
      const prima = camp; inBackground(setDoc(docImpostazioni(), { campagna: null }, { merge: true })); chiudiSheet(true);
      avviso("Messaggio chiuso", () => setDoc(docImpostazioni(), { campagna: prima }, { merge: true }));
    });
  }
  if (camp) schermataInvio(); else schermataTesto();
  apriSheet();
}

// =====================================================================
// RIEPILOGO
// =====================================================================
function renderSoldi() {
  const nomeMese = (k) => new Date(k + "-01T00:00").toLocaleDateString("it-IT", { month: "long", year: "numeric" });
  const meseBreve = (k) => new Date(k + "-01T00:00").toLocaleDateString("it-IT", { month: "short", year: "2-digit" });
  const sposta = (k, d) => { const [y, m] = k.split("-").map(Number); return new Date(Date.UTC(y, m - 1 + d, 1)).toISOString().slice(0, 7); };
  const ultimo = oggi().slice(0, 7);
  const m = riepilogo(acquisti, vendite, meseSel), tot = riepilogo(acquisti, vendite);
  const merce = valoreMagazzino(acquisti, vendite), merceArrivo = valoreInArrivo(acquisti, vendite), persi = valoreTolti(acquisti);
  const mesi = mesiPresenti(acquisti, vendite).map(k => ({ k, ...riepilogo(acquisti, vendite, k) }));
  const max = Math.max(1, ...mesi.map(x => Math.abs(x.guadagno)));
  const tile = (cls, ico, val, lbl) => `<div class="tile ${cls}"><div class="t-ico">${ico}</div><div class="t-val num">${euro(val)}</div><div class="t-lbl">${lbl}</div></div>`;

  const situazione = (() => {
    const r2 = (n) => Math.round(n * 100) / 100, im = incassoMagazzino();
    const cassa = r2(tot.incassato - tot.spesoAcquisti);                      // Cassa oggi = Incassato − Speso
    const stimati = r2(somma(acquisti.filter(fatturaInAttesa), totaleAcquisto));
    const ottimista = r2(cassa + tot.daIncassare + im.valore), prudente = r2(cassa + tot.daIncassare + merce);
    const segno = (n) => `${n > 0 ? "+" : n < 0 ? "−" : ""}${euro(Math.abs(n))}`, col = (n) => n >= 0 ? "var(--green)" : "var(--red)";
    // chi deve cosa: un ordine per riga, il più vecchio in alto
    const idx = indiceProdotti(acquisti);
    const debiti = vendite.filter(v => !isMia(v) && !v.pagato).map(v => ({ v, c: calcolaVendita(v, idx) })).filter(x => x.c.daIncassare > 0)
      .sort((a, b) => String(a.v.data).localeCompare(String(b.v.data)));
    return `<div class="card situazione"><div class="livello-eti">La tua situazione, da quando hai iniziato</div>
      <div class="sit-riga"><span>Incassato dalle clienti</span><b class="num">${euro(tot.incassato)}</b></div>
      <div class="sit-riga"><span>Speso in acquisti Yves Rocher${stimati ? `<br><small>di cui ${euro(stimati)} <span class="stima-eti">stima</span> (fatture non ancora arrivate)</small>` : ""}</span><b class="num">−${euro(tot.spesoAcquisti)}</b></div>
      <div class="sit-riga sit-tot"><span>Cassa oggi</span><b class="num" style="color:${col(cassa)}">${segno(cassa)}</b></div>
      <div class="sit-riga"><span>+ Ti devono ancora le clienti</span><b class="num">${euro(tot.daIncassare)}</b></div>
      ${debiti.length ? `<div class="debiti">${debiti.map(({ v, c }) => `<div class="debito"><div><b>${esc(nomeVendita(v))}</b><small>${dataLunga(v.data)} · ${esc(elencoRighe(v.righe || []))}</small></div>
          <span class="num">${euro(c.daIncassare)}</span><button class="rapido c-green" data-sit-paga="${v.id}">Pagato</button></div>`).join("")}</div>` : ""}
      <div class="sit-riga"><span>+ Merce in magazzino</span><b class="num">${euro(im.valore)} <small>ai tuoi prezzi</small><br>${euro(merce)} <small>a costo</small></b></div>
      <div class="sit-riga sit-fin"><span>Risultato finale previsto</span><b class="num" style="color:${col(ottimista)}">${segno(ottimista)}</b></div>
      <div class="sit-riga"><span>Versione prudente (magazzino a costo)</span><b class="num" style="color:${col(prudente)}">${segno(prudente)}</b></div>
      <div class="hint">Vale solo se vendi tutto il magazzino a prezzo pieno e incassi tutto. ${im.senzaPrezzo ? `${plurale(im.senzaPrezzo, "prodotto senza prezzo di vendita è contato", "prodotti senza prezzo di vendita sono contati")} a costo anche nella versione ai tuoi prezzi. ` : ""}Gli omaggi non sono contati.</div></div>`;
  })();

  $("#view").innerHTML = `
    ${situazione}
    <div class="month-nav"><button id="m-prev" aria-label="Mese prima">‹</button><div class="m">${nomeMese(meseSel)}</div>
      <button id="m-next" aria-label="Mese dopo" ${meseSel >= ultimo ? "disabled style='opacity:.3'" : ""}>›</button></div>
    <div class="big-money ${m.guadagno >= 0 ? "c-green" : "c-pink"}"><div style="font-weight:700">Guadagno del mese</div>
      <div class="v num">${euro(m.guadagno)}</div><div style="font-size:14px;opacity:.85">prezzo di vendita meno quanto avevi pagato quei prodotti</div></div>
    ${htmlLivello(meseSel + "-15", false)}
    ${(() => { const sg = sogliaAcquisti(); if (!sg) return ""; const perc = m.spesoAcquisti / sg;
      return `<div class="card soglia-card"><div class="row"><span>Acquisti del mese</span><b class="num" style="color:${perc >= 1 ? "var(--red)" : "inherit"}">${euro(m.spesoAcquisti)} di ${euro(sg)}</b></div>
        <div class="progress"><span style="width:${Math.min(100, Math.round(perc * 100))}%;background:${perc >= 1 ? "var(--red)" : perc >= 0.8 ? "var(--gold)" : "var(--green)"}"></span></div>
        ${perc >= 1 ? `<div class="hint" style="color:var(--red)">Soglia superata di ${euro(m.spesoAcquisti - sg)}</div>` : `<div class="hint">Ti restano ${euro(sg - m.spesoAcquisti)} prima della soglia</div>`}</div>`; })()}
    <div class="tiles">
      ${tile("c-orange", "", m.spesoAcquisti, "speso in acquisti")}
      ${tile("c-green", "", m.incassato, "incassato")}
      ${tile("c-purple", "", m.daIncassare, "ancora da incassare")}
      ${tile("c-pink", "", m.spesoPerMe, "speso per te")}
      ${tile("c-blue", "", m.venduto, "venduto alle clienti")}
      ${tile("c-gold", "", merce, "merce in casa (oggi)")}
    </div>

    ${htmlClassifica(meseSel + "-15")}

    <div class="section"><h2>Da sempre</h2></div>
    ${(() => { const idx = indiceProdotti(acquisti), gNonPagato = Math.round(somma(vendite.filter(v => !isMia(v) && !v.pagato), v => calcolaVendita(v, idx).guadagno) * 100) / 100;
      const mm = margineMagazzino(), ipotesi = Math.round((tot.guadagno + mm.margine) * 100) / 100;
      return `<div class="big-money ${tot.guadagno >= 0 ? "c-green" : "c-pink"}" style="padding:18px"><div>Guadagno da sempre</div>
        <div class="v num" style="font-size:40px">${tot.guadagno > 0 ? "+" : ""}${euro(tot.guadagno)}</div>
        <div style="font-size:14px;color:var(--muted)">sui prodotti già venduti: prezzo di vendita meno quanto li hai pagati</div>
        <div class="bil-righe">
          ${gNonPagato ? `<div><span>di cui ancora da incassare</span><b class="num">${euro(gNonPagato)}</b></div>` : ""}
          ${mm.pezzi ? `<div><span>Se vendi tutta la merce in magazzino ai tuoi prezzi (+${euro(mm.margine)})</span><b class="num" style="color:var(--green)">${ipotesi > 0 ? "+" : ""}${euro(ipotesi)}</b></div>` : ""}
          ${mm.senzaPrezzo ? `<div><span>${plurale(mm.senzaPrezzo, "prodotto in magazzino non ha", "prodotti in magazzino non hanno")} il prezzo di vendita: non conteggiati</span><b></b></div>` : ""}
          ${mm.persi ? `<div><span>Prodotti rotti, persi o regalati (già pagati)</span><b class="num" style="color:var(--red)">−${euro(mm.persi)}</b></div>` : ""}
        </div></div>`; })()}
    <div class="card">
      <div class="money-row"><span>Speso in acquisti</span><b class="num">${euro(tot.spesoAcquisti)}</b></div>
      <div class="money-row"><span>Incassato dalle clienti</span><b class="num">${euro(tot.incassato)}</b></div>
      <div class="money-row"><span>Ancora da incassare</span><b class="num">${euro(tot.daIncassare)}</b></div>
      <div class="money-row"><span>Speso per te</span><b class="num">${euro(tot.spesoPerMe)}</b></div>
      <div class="money-row"><span>Merce ancora in casa</span><b class="num">${euro(merce)}</b></div>
      <div class="money-row"><span><b>Guadagno</b></span><b class="num" style="color:${tot.guadagno >= 0 ? "var(--green)" : "var(--red)"}">${euro(tot.guadagno)}</b></div>
      <div class="hint">Dove sono finiti i soldi spesi: ${euro(tot.costoVenduto)} in prodotti venduti, ${euro(tot.spesoPerMe)} per te, ${euro(merce)} in magazzino${merceArrivo ? `, ${euro(merceArrivo)} ancora in arrivo` : ""}${persi ? `, ${euro(persi)} in prodotti rotti, persi o regalati` : ""}.</div>
    </div>

    <div class="section"><h2>Mese per mese</h2></div>
    <div class="card" style="padding:8px 14px">
      ${mesi.length ? mesi.map(x => `<button class="mese-riga ${x.k === meseSel ? "sel" : ""}" data-mese="${x.k}">
          <span class="mr-nome">${meseBreve(x.k)}</span>
          <span><span class="mr-barra"><span class="${x.guadagno >= 0 ? "pos" : "neg"}" style="width:${Math.max(3, Math.round(Math.abs(x.guadagno) / max * 100))}%"></span></span>
            <span class="mr-sub">speso ${euro(x.spesoAcquisti)} · incassato ${euro(x.incassato)}</span></span>
          <span class="mr-val num" style="color:${x.guadagno >= 0 ? "var(--green)" : "var(--red)"}">${euro(x.guadagno)}</span></button>`).join("")
        : `<div class="empty" style="padding:16px">Ancora niente.</div>`}
    </div>

    <div class="section"><h2>Impostazioni</h2></div>
    <div class="yesno" id="box-notifiche"><div class="yn-q">Notifiche</div><div class="hint" style="margin:0">Controllo…</div></div>
    <div class="yesno"><div class="yn-q">Livelli</div>
      <div class="hint" style="margin:-4px 0 10px">Il livello si calcola per trimestre (gennaio–marzo, aprile–giugno, luglio–settembre, ottobre–dicembre) sul "Se vendi tutto" di ogni ordine a Yves Rocher, cioè i prezzi di vendita dei prodotti ordinati. Regali e omaggi non contano.</div>
      <div class="livello-soglie">${[["base", "Base da"], ["expert", "Expert da"], ["prestige", "Prestige da"]].map(([k, t]) =>
        `<div><label>${t}</label><input data-lv-soglia="${k}" inputmode="decimal" value="${esc(inIt(prefLivelli().soglie[k]))}"></div>`).join("")}</div>
      <button class="c-blue" id="lv-salva" style="width:100%;margin-top:10px">Salva livelli</button></div>
    <div class="yesno"><div class="yn-q">Avvisami quando gli acquisti del mese superano</div>
      <div class="chips">${[[150, "150 €"], [250, "250 €"], [400, "400 €"], [0, "Mai"]].map(([x, t]) => `<button class="chip ${sogliaAcquisti() === x ? "sel" : ""}" data-soglia="${x}">${t}</button>`).join("")}</div>
      <div class="two-col" style="margin-top:10px"><input id="soglia-altro" inputmode="decimal" placeholder="Altra cifra €" value="${[150, 250, 400, 0].includes(sogliaAcquisti()) ? "" : esc(inIt(sogliaAcquisti()))}">
        <button class="c-gold" id="soglia-ok">Imposta</button></div>
      <div class="hint">Ti avviso in Oggi, quando salvi un ordine che la supera e con una notifica (se attive).</div></div>
    <div class="yesno"><div class="yn-q">Avvisami delle clienti che non comprano da</div><div class="chips">
      ${[[0, "Mai"], [30, "1 mese"], [60, "2 mesi"], [90, "3 mesi"]].map(([g, t]) => `<button class="chip ${Number(impostazioni.giorniRicontatto) === g ? "sel" : ""}" data-giorni="${g}">${t}</button>`).join("")}</div></div>
    <div class="stack">
      <button id="b-messaggi">Messaggi alle clienti<div class="hint">Personalizza i testi che mandi su WhatsApp</div></button>
      <button id="b-backup">Salva una copia di sicurezza${impostazioni.ultimoBackup ? `<div class="hint">Ultima: ${dataIt(impostazioni.ultimoBackup)}</div>` : ""}</button>
      <button id="b-export">Scarica tutto in Excel</button>
      <button id="b-import">Importa il vecchio file Excel</button>
      <button id="b-restore">Ripristina una copia di sicurezza</button>
    </div>
    <input type="file" id="file-restore" accept=".json,application/json" class="hidden">
    <button class="ghost" id="b-logout" style="width:100%;margin-top:22px">Esci (${esc(auth.currentUser?.email)})</button>
    <p class="versione" style="text-align:center">v55</p>`;
  $$("[data-mese]").forEach(b => b.addEventListener("click", () => { meseSel = b.dataset.mese; renderSoldi(); window.scrollTo({ top: 0, behavior: "smooth" }); }));
  $$("[data-sit-paga]").forEach(b => b.addEventListener("click", () => segnaPagati([b.dataset.sitPaga])));
  $("#m-prev").addEventListener("click", () => { meseSel = sposta(meseSel, -1); renderSoldi(); });
  $("#m-next").addEventListener("click", () => { if (meseSel < ultimo) { meseSel = sposta(meseSel, 1); renderSoldi(); } });
  disegnaNotifiche();
  $$("[data-giorni]").forEach(b => b.addEventListener("click", () => setDoc(docImpostazioni(), { giorniRicontatto: Number(b.dataset.giorni) }, { merge: true })));
  $("#lv-salva").addEventListener("click", () => {
    const soglie = Object.fromEntries($$("[data-lv-soglia]").map(i => [i.dataset.lvSoglia, numIt(i.value)]));
    if (!(soglie.base < soglie.expert && soglie.expert < soglie.prestige)) return avviso("Le soglie devono crescere: Base < Expert < Prestige");
    setDoc(docImpostazioni(), { livelli: { ...prefLivelli(), soglie } }, { merge: true }); avviso("Livelli salvati");
  });
  $$("[data-soglia]").forEach(b => b.addEventListener("click", () => { setDoc(docImpostazioni(), { sogliaAcquisti: Number(b.dataset.soglia) }, { merge: true }); avviso(Number(b.dataset.soglia) ? `Soglia impostata a ${euro(Number(b.dataset.soglia))} al mese` : "Soglia disattivata"); }));
  $("#soglia-ok").addEventListener("click", () => { const x = numIt($("#soglia-altro").value); if (!x) return $("#soglia-altro").focus();
    setDoc(docImpostazioni(), { sogliaAcquisti: x }, { merge: true }); avviso(`Soglia impostata a ${euro(x)} al mese`); });
  $("#b-messaggi").addEventListener("click", apriMessaggi);
  $("#b-backup").addEventListener("click", scaricaBackup);
  $("#b-export").addEventListener("click", esportaCsv);
  $("#b-import").addEventListener("click", sceltaFileExcel);
  $("#b-restore").addEventListener("click", () => $("#file-restore").click());
  $("#file-restore").addEventListener("change", e => { if (e.target.files[0]) ripristinaBackup(e.target.files[0]); e.target.value = ""; });
  $("#b-logout").addEventListener("click", () => { if (confirm("Vuoi uscire?")) signOut(auth); });
}

// =====================================================================
// COPIE DI SICUREZZA, EXCEL
// =====================================================================
function bannerBackup() {
  if (acquisti.length + vendite.length < 5) return "";
  const ultimo = impostazioni.ultimoBackup;
  const giorni = ultimo ? giorniDa(ultimo) : null;
  if (giorni !== null && giorni < 30) return "";
  return `<div class="banner"><span>${ultimo ? `Ultima copia di sicurezza ${giorni} giorni fa` : "Fai una copia di sicurezza dei tuoi dati"}</span>
    <button class="pill c-gold" id="banner-backup">Salva copia</button></div>`;
}
const COLLEZIONI = ["clienti", "acquisti", "vendite", "catalogo", "movimentiOmaggi", "ordini"];
async function scaricaBackup() {
  const dati = { app: "ordini-beauty", versione: 2, creato: new Date().toISOString(),
    clienti, acquisti, vendite, catalogo, movimentiOmaggi: movimenti, ordini: ordiniVecchi,
    impostazioni: { giorniRicontatto: impostazioni.giorniRicontatto, convertito: impostazioni.convertito || null } };
  const json = JSON.stringify(dati, (k, v) => (v && typeof v === "object" && typeof v.toDate === "function") ? v.toDate().toISOString() : v, 2);
  scarica(new Blob([json], { type: "application/json" }), `copia-ordini-${oggi()}.json`);
  await setDoc(docImpostazioni(), { ultimoBackup: oggi() }, { merge: true });
  avviso("Copia di sicurezza scaricata");
}
async function ripristinaBackup(file) {
  let dati;
  try { dati = JSON.parse(await file.text()); } catch { return alert("Il file non è una copia di sicurezza valida."); }
  if (dati.app !== "ordini-beauty") return alert("Il file non è una copia di sicurezza di questa app.");
  if (!confirm(`Ripristino ${dati.clienti?.length || 0} clienti, ${dati.acquisti?.length || 0} acquisti e ${dati.vendite?.length || 0} vendite. Continuo?`)) return;
  const ops = [];
  for (const nome of COLLEZIONI) for (const { id, ...resto } of dati[nome === "movimentiOmaggi" ? "movimentiOmaggi" : nome] || []) ops.push([doc(col(nome), id || nuovoId()), resto]);
  await scriviABlocchi(ops);
  if (dati.impostazioni) await setDoc(docImpostazioni(), dati.impostazioni, { merge: true });
  avviso("✓ Dati ripristinati");
}
async function scriviABlocchi(ops) {
  for (let i = 0; i < ops.length; i += 400) {
    const b = writeBatch(db);
    ops.slice(i, i + 400).forEach(([ref, dati]) => b.set(ref, pulisci(dati)));
    await b.commit();
  }
}
function scarica(blob, nome) {
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = nome;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
function esportaCsv() {
  const n = (x) => (Number(x) || 0).toFixed(2).replace(".", ",");
  const q = (s) => `"${String(s ?? "").replace(/"/g, '""')}"`;
  const indice = indiceProdotti(acquisti);
  const righe = [["Tipo", "Data", "Chi / N° ordine", "Prodotto", "Quantità", "Prezzo o costo a pezzo", "Totale", "Costo", "Guadagno", "Pagato", "Consegnato / Arrivato"].join(";")];
  for (const a of [...acquisti].reverse()) for (const p of a.prodotti || [])
    righe.push(["Acquisto", dataIt(a.data), q(a.numeroOrdine ? "n° " + a.numeroOrdine : ""), q(p.nome), qtaDi(p), n(p.costo), n(p.costo * qtaDi(p)), "", "", "sì", a.arrivato === false ? "no" : "sì"].join(";"));
  for (const v of [...vendite].reverse()) for (const r of v.righe || []) {
    const c = costoRiga(r, indice);
    righe.push([isMia(v) ? "Per me" : "Vendita", dataIt(v.data), q(nomeVendita(v)), q(r.nome), qtaDi(r), n(r.prezzo), n(r.prezzo * qtaDi(r)),
      c === null ? "da ordinare" : n(c), c === null || isMia(v) ? "" : n(r.prezzo * qtaDi(r) - c), v.pagato ? "sì" : "no", r.consegnato ? "sì" : "no"].join(";"));
  }
  scarica(new Blob(["﻿" + righe.join("\n")], { type: "text/csv;charset=utf-8" }), `ordini-beauty-${oggi()}.csv`);
  avviso("File Excel scaricato");
}

function sceltaFileExcel() {
  const i = document.createElement("input");
  i.type = "file"; i.accept = ".xlsx,.xls,.csv"; i.className = "hidden";
  document.body.appendChild(i);
  i.addEventListener("change", () => { if (i.files[0]) importaExcel(i.files[0]); i.remove(); });
  i.click();
}
function caricaSheetJS() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  return new Promise((ok, ko) => {
    const s = document.createElement("script");
    s.src = "https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js";
    s.onload = () => ok(window.XLSX); s.onerror = () => ko(new Error("Serve la connessione per leggere il file Excel."));
    document.head.appendChild(s);
  });
}
async function importaExcel(file) {
  let risultato;
  try {
    const XLSX = await caricaSheetJS();
    const wb = XLSX.read(await file.arrayBuffer(), { cellDates: true });
    risultato = convertiFoglio(XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: null }));
  } catch (err) { return alert("Non riesco a leggere il file: " + err.message); }
  const { ordini: dalFile, nomiClienti, scartate } = risultato;
  if (!dalFile.length) return alert("Nel file non ho trovato ordini da importare.");
  const idPerNome = new Map(clienti.map(c => [chiave(c.nome), c.id]));
  const nuoviNomi = nomiClienti.filter(n => !idPerNome.has(chiave(n)));
  const clientiNuovi = nuoviNomi.map(nome => ({ id: nuovoId(), nome }));
  clientiNuovi.forEach(c => idPerNome.set(chiave(c.nome), c.id));
  const ordiniConId = dalFile.map(({ _controllo, ...o }, i) => ({ ...o, id: "xls" + i, righe: o.righe.map(({ clienteNome, ...r }) => ({ ...r, clienteId: clienteNome ? idPerNome.get(chiave(clienteNome)) : r.clienteId })) }));
  const { acquisti: acqN, vendite: venN } = convertiOrdini(ordiniConId, nuovoId);
  acqN.forEach(a => { delete a.migratoDa; a.importato = true; });
  venN.forEach(v => { v.migrataDa = "xls:" + v.migrataDa; v.importata = true; });
  const t = riepilogo(acqN, venN);
  const guadagnoFile = dalFile.reduce((s, o) => s + o._controllo.entrate - o._controllo.uscite, 0);
  const date = dalFile.map(o => o.data).sort();
  const gia = acquisti.some(a => a.importato);
  sheetChiudi = null;
  $("#sheet-body").innerHTML = testataSheet("Importa da Excel", false) + `
    <div class="sh-main"><div class="question">Ho trovato ${plurale(dalFile.length, "ordine", "ordini")}</div>
      <p class="q-hint">dal ${dataIt(date[0])} al ${dataIt(date.at(-1))} · ${plurale(nuoviNomi.length, "cliente nuova", "clienti nuove")}</p>
      ${gia ? `<div class="banner">Hai già importato un file: importarlo di nuovo duplica gli ordini.</div>` : ""}
      <div class="tiles">
        <div class="tile c-pink"><div class="t-ico"></div><div class="t-val num">${euro(guadagnoFile)}</div><div class="t-lbl">guadagno nel vecchio file</div></div>
        <div class="tile c-green"><div class="t-ico"></div><div class="t-val num">${euro(t.guadagno)}</div><div class="t-lbl">guadagno vero</div></div></div>
      <p class="hint">Ogni riga diventa un ordine a Yves Rocher (quello che hai pagato) e le vendite alle clienti. Il vecchio file contava come perdita i ${euro(t.spesoPerMe)} spesi per te.</p>
      <p class="hint">Gli ordini con più clienti li divido io usando le sigle che avevi scritto (es. MTA, NR); quelli che non capisco li puoi dividere dopo. Tutto risulta pagato, consegnato e arrivato.</p>
      ${scartate.length ? `<p class="hint">Righe saltate: ${scartate.map(s => `${s.riga} (${s.motivo})`).join(", ")}</p>` : ""}</div>
    <div class="sh-foot"><button class="big primary" id="imp-ok">Importa</button></div>`;
  $("#sh-back").addEventListener("click", () => chiudiSheet());
  $("#imp-ok").addEventListener("click", async () => {
    $("#imp-ok").disabled = true; $("#imp-ok").textContent = "Importo…";
    const ops = [...clientiNuovi.map(c => [doc(col("clienti"), c.id), { nome: c.nome, telefono: "", note: "" }]),
      ...acqN.map(a => [refAcquisto(a.id), senzaId(a)]), ...venN.map(v => [refVendita(v.id), senzaId(v)])];
    try { await scriviABlocchi(ops);
      const div = dividiAutomaticamente(venN, acqN, clientiNuovi);
      if (div.mod.length) await applicaModifiche(div.mod);
      await setDoc(docImpostazioni(), { convertito: impostazioni.convertito || oggi() }, { merge: true });
      chiudiSheet(true); avviso(`✓ Importati ${dalFile.length} ordini${div.fatte ? ` · ${plurale(div.fatte, "di gruppo diviso", "di gruppo divisi")}` : ""}`); vai("vendite"); }
    catch (err) { alert("Errore durante l'importazione: " + err.message); $("#imp-ok").disabled = false; $("#imp-ok").textContent = "Importa"; }
  });
  apriSheet();
}

// =====================================================================
// CONVERSIONE DAI VECCHI ORDINI (una volta sola)
// =====================================================================
function serveConversione() {
  return ["acquisti", "vendite", "ordini", "impostazioni"].every(k => caricati.has(k))
    && ordiniVecchi.length > 0 && !acquisti.length && !vendite.length && !impostazioni.convertito;
}
function renderConversione() {
  $("#view").innerHTML = `<div class="welcome">
    <h2>Nuova versione dell'app</h2>
    <div>Adesso l'app ha due sezioni: <b>Acquisti</b> (gli ordini a Yves Rocher) e <b>Vendite</b> (gli ordini delle clienti).</div>
    <ol><li>Trasformo i tuoi ${plurale(ordiniVecchi.length, "ordine", "ordini")} nel nuovo formato.</li>
      <li>I conti restano uguali: guadagni, spese e incassi.</li>
      <li>Divido io gli ordini con più clienti, usando le sigle che avevi scritto.</li>
      <li>Prima scarico una copia di sicurezza, per sicurezza.</li></ol>
    <button class="big primary" id="converti">Trasforma i miei ordini</button></div>`;
  $("#converti").addEventListener("click", async () => {
    $("#converti").disabled = true; $("#converti").textContent = "Trasformo…";
    try {
      await scaricaBackup();
      const { acquisti: acqN, vendite: venN } = convertiOrdini(completaCostiScorta(structuredClone(ordiniVecchi)), nuovoId);
      await scriviABlocchi([...acqN.map(a => [refAcquisto(a.id), senzaId(a)]), ...venN.map(v => [refVendita(v.id), senzaId(v)])]);
      const div = dividiAutomaticamente(venN, acqN);
      if (div.mod.length) await applicaModifiche(div.mod);
      await setDoc(docImpostazioni(), { convertito: oggi() }, { merge: true });
      avviso(`✓ Fatto: ${plurale(acqN.length, "acquisto", "acquisti")}${div.fatte ? ` · ${plurale(div.fatte, "ordine di gruppo diviso", "ordini di gruppo divisi")}` : ""}`);
    } catch (err) { alert("Qualcosa non è andato: " + err.message + "\nI tuoi dati vecchi non sono stati toccati."); $("#converti").disabled = false; }
  });
}

// =====================================================================
// NOTIFICHE (Worker Cloudflare)
// =====================================================================
let workerUrlFile = null;
// Indirizzo del Worker: prima quello salvato nell'app (Riepilogo → Notifiche), poi notifiche-config.js
async function leggiWorkerUrl() {
  if (impostazioni.workerUrl) return String(impostazioni.workerUrl).trim().replace(/\/+$/, "");
  if (workerUrlFile !== null) return workerUrlFile;
  try {
    const r = await fetch("notifiche-config.js", { cache: "no-store" });
    const t = r.ok ? await r.text() : "";
    workerUrlFile = (t.replace(/^\s*\/\/.*$/gm, "").match(/https:\/\/[^"'`\s]+\.workers\.dev[^"'`\s]*/) || [""])[0].replace(/\/+$/, "");
  } catch { workerUrlFile = ""; }
  return workerUrlFile;
}
const NOTIFICHE_BASE = { ora: 9, compleanni: true, arrivi: true, pagamenti: true, ricontatti: false, ordinare: true, soglia: true, livelli: true };
const prefNotifiche = () => ({ ...NOTIFICHE_BASE, ...(impostazioni.notifiche || {}) });
const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const versioneIOS = () => { const m = navigator.userAgent.match(/OS (\d+)_(\d+)/); return m ? Number(m[1]) + Number(m[2]) / 100 : null; };
const daHome = () => window.navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
const b64uInBytes = (s) => { const b = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)); return Uint8Array.from(b, c => c.charCodeAt(0)); };
const bytesUguali = (a, b) => a && b && a.byteLength === b.byteLength && new Uint8Array(a).every((x, i) => x === new Uint8Array(b)[i]);
const tokenCasuale = () => [...crypto.getRandomValues(new Uint8Array(24))].map(x => x.toString(16).padStart(2, "0")).join("");
async function chiamaWorker(percorso, corpo) {
  const url = await leggiWorkerUrl();
  const r = await fetch(url + percorso, corpo ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(corpo) } : {});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.errore || `errore ${r.status}`); e.dati = j; throw e; }
  return j;
}
async function iscrizioneDispositivo() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}
let chiaveVapid = null;          // scaricata prima, così l'iscrizione parte subito dal tocco (iPhone lo richiede)
async function prendiChiaveVapid() {
  if (chiaveVapid) return chiaveVapid;
  const { chiave: k } = await chiamaWorker("/vapid");
  if (!k) throw new Error("Il Worker non ha la chiave VAPID_PUBLIC_KEY");
  chiaveVapid = k; return k;
}

async function disegnaNotifiche() {
  const box = $("#box-notifiche"); if (!box) return;
  const url = await leggiWorkerUrl();
  if (!box.isConnected) return;   // la pagina è stata ridisegnata nel frattempo
  const p = prefNotifiche();
  const campoUrl = `<details class="more" style="margin-top:12px;background:var(--bg)" ${url ? "" : "open"}><summary>Indirizzo del Worker</summary>
      <input id="worker-url" placeholder="https://beauty-ordini-notifiche.tuonome.workers.dev" value="${esc(impostazioni.workerUrl || url)}" autocomplete="off" autocapitalize="off">
      <button class="c-blue" id="worker-salva" style="margin-top:8px;width:100%">Salva indirizzo</button>
      <div class="hint">Lo trovi nella pagina del Worker su Cloudflare, finisce con <b>.workers.dev</b>. Salvato qui, vale su tutti i dispositivi.</div></details>`;
  let corpo;
  if (!url) corpo = `<div class="hint" style="margin:0">Scrivi qui sotto l'indirizzo del Worker Cloudflare.</div>`;
  else if (isIOS() && !daHome()) corpo = `<div class="hint" style="margin:0">Su iPhone le notifiche funzionano solo con l'app aggiunta alla schermata Home:
      in Safari tocca <b>Condividi</b> → <b>Aggiungi alla schermata Home</b>, poi apri l'app da lì.</div>`;
  else if (!("PushManager" in window) || !("Notification" in window)) corpo = `<div class="hint" style="margin:0">Questo browser non supporta le notifiche${isIOS() ? " (serve iOS 16.4 o più recente)" : ""}.</div>`;
  else if (Notification.permission === "denied") corpo = `<div class="hint" style="margin:0">Le notifiche sono bloccate. Su iPhone: Impostazioni → Notifiche → Ordini → Consenti notifiche.</div>`;
  else {
    const sub = await iscrizioneDispositivo();
    if (!box.isConnected) return;
    if (!sub) { corpo = `<div class="hint" style="margin:0 0 10px">Ti avviso io di compleanni, pacchi in ritardo, pagamenti, cose da ordinare e soglia di spesa.</div>
      <button class="big primary" id="notif-attiva">Attiva su questo dispositivo</button>`; prendiChiaveVapid().catch(() => {}); }
    else corpo = `<div class="hint" style="margin:0 0 10px;color:var(--green)"><b>✓ Attive su questo dispositivo</b></div>
      <div class="yn-q" style="font-size:16px">A che ora?</div>
      <div class="chips small-chips">${[8, 9, 12, 18, 20].map(h => `<button class="chip ${p.ora === h ? "sel" : ""}" data-nora="${h}">${h}:00</button>`).join("")}</div>
      <div class="yn-q" style="font-size:16px;margin-top:14px">Avvisami di…</div>
      <div class="chips small-chips">${[["compleanni", "Compleanni"], ["arrivi", "Pacchi in ritardo"], ["pagamenti", "Pagamenti da chiedere"], ["ordinare", "Richieste da ordinare"], ["soglia", "Soglia acquisti"], ["livelli", "Nuovo livello"], ["ricontatti", "Clienti da sentire"]]
        .map(([k, t]) => `<button class="chip ${p[k] ? "sel" : ""}" data-ntipo="${k}">${t}</button>`).join("")}</div>
      <div class="stack" style="margin-top:14px"><button id="notif-prova">Mandami una prova</button>
        <button class="danger" id="notif-off" style="text-align:center">Disattiva su questo dispositivo</button></div>`;
  }
  if (!box.isConnected) return;
  box.innerHTML = `<div class="yn-q">Notifiche</div>${corpo}${campoUrl}
    <button id="notif-check" style="width:100%;margin-top:10px">Controlla perché non funzionano</button><div id="notif-esito"></div>`;
  $("#notif-attiva", box)?.addEventListener("click", attivaNotifiche);
  $("#notif-prova", box)?.addEventListener("click", async () => {
    try { await programmaNotifiche(true); const r = await chiamaWorker("/prova", { utente: uid, token: impostazioni.pushToken });
      avviso(r.inviate ? "Inviata: arriva tra pochi secondi" : "Il Worker non è riuscito a mandarla: tocca “Controlla”"); }
    catch (e) { alert("Non sono riuscita a mandare la prova: " + e.message + "\n\nTocca “Controlla perché non funzionano”."); }
  });
  $("#notif-off", box)?.addEventListener("click", async () => {
    const sub = await iscrizioneDispositivo();
    if (sub) { try { await chiamaWorker("/disiscrivi", { utente: uid, token: impostazioni.pushToken, endpoint: sub.endpoint }); } catch {} await sub.unsubscribe(); }
    avviso("Notifiche disattivate su questo dispositivo"); disegnaNotifiche();
  });
  $("#worker-salva", box).addEventListener("click", async () => {
    const v = $("#worker-url", box).value.trim().replace(/\/+$/, "");
    if (v && !/^https:\/\/[^\s/]+\.workers\.dev$/.test(v) && !confirm("L'indirizzo di solito è tipo https://nome.tuonome.workers.dev. Lo salvo lo stesso?")) return;
    chiaveVapid = null;
    await setDoc(docImpostazioni(), { workerUrl: v || null }, { merge: true });
    avviso(v ? "Indirizzo salvato" : "Indirizzo tolto");
  });
  $("#notif-check", box).addEventListener("click", controllaNotifiche);
  $$("[data-nora]", box).forEach(b => b.addEventListener("click", () => setDoc(docImpostazioni(), { notifiche: { ...p, ora: Number(b.dataset.nora) } }, { merge: true })));
  $$("[data-ntipo]", box).forEach(b => b.addEventListener("click", () => setDoc(docImpostazioni(), { notifiche: { ...p, [b.dataset.ntipo]: !p[b.dataset.ntipo] } }, { merge: true })));
}

async function attivaNotifiche() {
  try {
    // l'iscrizione deve partire subito dal tocco: niente attese di rete prima del permesso
    const permesso = await Notification.requestPermission();
    if (permesso !== "granted") { avviso("Senza il permesso non posso mandarti notifiche"); return disegnaNotifiche(); }
    const k = chiaveVapid || await prendiChiaveVapid();
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uInBytes(k) });
    let token = impostazioni.pushToken;
    if (!token) { token = tokenCasuale(); await setDoc(docImpostazioni(), { pushToken: token, notifiche: prefNotifiche() }, { merge: true }); impostazioni.pushToken = token; }
    await chiamaWorker("/iscrivi", { utente: uid, token, subscription: sub.toJSON() });
    await programmaNotifiche(true);
    avviso("Notifiche attive! Prova “Mandami una prova”");
  } catch (e) { alert("Non sono riuscita ad attivare le notifiche: " + e.message + "\n\nTocca “Controlla perché non funzionano”."); }
  disegnaNotifiche();
}

// Controllo passo per passo: dice cosa non va e come sistemarlo
async function controllaNotifiche() {
  const out = $("#notif-esito"); const righe = [];
  const pulsante = $("#notif-check");
  const metti = (stato, titolo, dettaglio = "") => { righe.push({ stato, titolo, dettaglio }); out.innerHTML = disegnaEsito(righe); };
  const disegnaEsito = (r) => `<div class="esito">${r.map(x => `<div class="es-riga es-${x.stato}"><span>${{ ok: "✓", no: "✕", forse: "!", info: "i" }[x.stato]}</span>
    <div><b>${esc(x.titolo)}</b>${x.dettaglio ? `<div class="hint" style="margin:2px 0 0">${x.dettaglio}</div>` : ""}</div></div>`).join("")}
    ${r.length ? `<button class="pill" id="esito-copia" style="margin-top:8px">Copia il risultato</button>` : ""}</div>`;
  const fine = () => out.querySelector("#esito-copia")?.addEventListener("click", async () => {
    const t = righe.map(x => `${{ ok: "OK", no: "NO", forse: "?", info: "i" }[x.stato]} ${x.titolo}${x.dettaglio ? " — " + x.dettaglio.replace(/<[^>]+>/g, "") : ""}`).join("\n");
    try { await navigator.clipboard.writeText(t); avviso("Copiato: incollalo nella chat"); } catch { alert(t); }
  });
  pulsante.disabled = true;
  try {
    // 1. indirizzo
    const url = await leggiWorkerUrl();
    if (!url) { metti("no", "Manca l'indirizzo del Worker", "Scrivilo in “Indirizzo del Worker” qui sopra e tocca Salva."); return; }
    metti("ok", "Indirizzo del Worker", esc(url));
    // 2. raggiungibile + ORIGINE
    let info = null;
    try { info = await (await fetch(url + "/", { cache: "no-store" })).json(); }
    catch {
      let esiste = false; try { await fetch(url + "/", { mode: "no-cors", cache: "no-store" }); esiste = true; } catch {}
      if (esiste) metti("no", "Il Worker risponde ma blocca questa app",
        `Nel Worker la variabile <b>ORIGINE</b> deve essere esattamente <b>${esc(location.origin)}</b> (senza barra finale). Poi Deploy.`);
      else metti("no", "Non riesco a raggiungere il Worker", "Controlla l'indirizzo (deve iniziare con https:// e finire con .workers.dev) e che il Worker sia pubblicato (Deploy).");
      return;
    }
    if (!info?.ok) { metti("no", "A quell'indirizzo non c'è il Worker giusto", "Hai incollato worker.js nell'editor di Cloudflare e premuto Deploy?"); return; }
    metti("ok", "Il Worker risponde a questa app");
    // 3. configurazione del Worker (se è la versione nuova la dice)
    if (info.controlli) {
      const c = info.controlli;
      metti(c.kv ? "ok" : "no", "Archivio KV collegato", c.kv ? "" : "Settings → Bindings → KV namespace con nome <b>PROMEMORIA</b> (maiuscolo).");
      metti(c.chiavePubblica ? "ok" : "no", "Chiave VAPID_PUBLIC_KEY", c.chiavePubblica ? "" : "Manca o è incompleta: ricopiala da genera-chiavi.html.");
      metti(c.chiavePrivata ? "ok" : "no", "Chiave VAPID_PRIVATE_JWK", c.chiavePrivata ? "" : esc(c.erroreChiave || "Manca o è copiata a metà: va incollato tutto, dalla { alla }."));
      if (c.chiavePubblica && c.chiavePrivata) metti(c.coppiaGiusta ? "ok" : "no", "Le due chiavi vanno insieme", c.coppiaGiusta ? "" : "Pubblica e privata vengono da generazioni diverse: ricreale e ricopiale entrambe.");
      metti(c.subject ? "ok" : "forse", "VAPID_SUBJECT", c.subject ? esc(c.subject) : "Metti <b>mailto:</b> seguito dalla tua email vera.");
      metti(c.cron ? "ok" : "forse", "Invio automatico ogni ora (Cron)", c.cron ? `ultimo giro: ${new Date(c.cron).toLocaleString("it-IT")}` : "Non risulta ancora partito: Settings → Triggers → Cron <b>0 * * * *</b> (può servire fino a un'ora).");
    } else metti("forse", "Il Worker è una versione vecchia", "Ricarica su Cloudflare il nuovo <b>worker.js</b>: così posso controllare anche chiavi e archivio.");
    // 4. dispositivo
    if (isIOS()) {
      const v = versioneIOS();
      if (v && v < 16.04) { metti("no", `iOS ${String(v).replace(".", ",")}: troppo vecchio`, "Le notifiche delle app web servono da iOS 16.4: aggiorna l'iPhone."); return; }
      if (!daHome()) { metti("no", "App aperta da Safari", "Aggiungila alla schermata Home (Condividi → Aggiungi alla schermata Home) e aprila dall'icona."); return; }
      metti("ok", "App aperta dalla schermata Home");
    }
    if (!("Notification" in window) || !("PushManager" in window)) { metti("no", "Questo browser non supporta le notifiche"); return; }
    if (Notification.permission === "denied") { metti("no", "Notifiche bloccate", "iPhone: Impostazioni → Notifiche → Ordini → Consenti. Mac: impostazioni del sito nel browser."); return; }
    if (Notification.permission !== "granted") { metti("forse", "Permesso non ancora dato", "Tocca “Attiva su questo dispositivo”."); return; }
    metti("ok", "Permesso notifiche dato");
    // 5. iscrizione e chiave
    const sub = await iscrizioneDispositivo();
    if (!sub) { metti("no", "Questo dispositivo non è iscritto", "Tocca “Attiva su questo dispositivo”."); return; }
    try {
      const k = await prendiChiaveVapid();
      const stessa = bytesUguali(sub.options?.applicationServerKey, b64uInBytes(k).buffer);
      if (sub.options?.applicationServerKey && !stessa) {
        metti("no", "Iscritto con chiavi vecchie", "Le chiavi del Worker sono cambiate: tocca “Disattiva su questo dispositivo” e poi di nuovo “Attiva”.");
        return;
      }
    } catch (e) { metti("no", "Il Worker non dà la chiave pubblica", esc(e.message)); return; }
    metti("ok", "Dispositivo iscritto");
    if (!impostazioni.pushToken) { metti("no", "Manca il codice di iscrizione", "Disattiva e riattiva le notifiche."); return; }
    try { await chiamaWorker("/iscrivi", { utente: uid, token: impostazioni.pushToken, subscription: sub.toJSON() }); metti("ok", "Il Worker conosce questo dispositivo"); }
    catch (e) { metti("no", "Il Worker rifiuta l'iscrizione", esc(e.message) + (/codice/.test(e.message) ? " — disattiva e riattiva le notifiche." : "")); return; }
    // 6. prova vera
    try {
      const r = await chiamaWorker("/prova", { utente: uid, token: impostazioni.pushToken });
      const mio = (r.dettagli || []).find(d => d.endpoint === sub.endpoint.slice(-24)) || (r.dettagli || [])[0];
      if (r.inviate) metti("ok", "Prova inviata dal Worker", "Deve arrivare entro pochi secondi. Se non arriva: controlla che non sia attiva la modalità Full Immersion / Non disturbare.");
      else metti("no", "Il servizio di Apple/Google ha rifiutato la notifica", mio ? `Risposta ${mio.stato}: ${esc(mio.testo || "")}. ${spiegaRifiuto(mio)}` : "");
    } catch (e) {
      const d = e.dati?.dettagli?.[0];
      metti("no", "La prova non è partita", esc(e.message) + (d ? ` — risposta ${d.stato}: ${esc(d.testo || "")}. ${spiegaRifiuto(d)}` : ""));
    }
  } finally { pulsante.disabled = false; fine(); }
}
function spiegaRifiuto(d) {
  const t = String(d.testo || "");
  if (d.stato === 403 && /BadJwtToken|jwt|vapid/i.test(t)) return "Problema con le chiavi o con VAPID_SUBJECT: controlla che il subject sia mailto: + una email vera, poi disattiva e riattiva.";
  if (d.stato === 403) return "Le chiavi non corrispondono all'iscrizione: disattiva e riattiva le notifiche su questo dispositivo.";
  if (d.stato === 404 || d.stato === 410) return "Iscrizione scaduta: disattiva e riattiva le notifiche.";
  if (d.stato === 400) return "Richiesta non valida: ricarica su Cloudflare l'ultimo worker.js.";
  return "";
}

function calcolaPromemoria() {
  const p = prefNotifiche();
  const oraTxt = String(p.ora).padStart(2, "0") + ":00:00";
  const quando = (giorno) => new Date(`${giorno}T${oraTxt}`).getTime();
  const piu = (iso, n) => new Date(Date.parse(iso + "T00:00Z") + n * 86400000).toISOString().slice(0, 10);
  const tra = (a, b) => Math.round((Date.parse(b + "T00:00Z") - Date.parse(a + "T00:00Z")) / 86400000);
  const indice = indiceProdotti(acquisti), oggiIso = oggi(), lista = [];
  if (p.compleanni) for (const c of clienti) {
    const pc = prossimoCompleanno(c.compleanno);
    if (pc && pc.giorni <= 14 && c.auguriFatti !== pc.data)
      lista.push({ id: `comp:${c.id}:${pc.data}`, quando: quando(pc.data), titolo: `Oggi compie gli anni ${c.nome}`, testo: "Apri l'app e mandale gli auguri su WhatsApp." });
  }
  for (let i = 0; i < 7; i++) {
    const g = piu(oggiIso, i), parti = [];
    if (p.arrivi) { const n = acquisti.filter(a => a.arrivato === false && a.data && tra(a.data, g) >= 10).length;
      if (n) parti.push(`${n === 1 ? "1 ordine aspetta" : n + " ordini aspettano"} da più di 10 giorni`); }
    if (p.pagamenti) { const vv = vendite.filter(v => !isMia(v) && !v.pagato && v.data && tra(v.data, g) >= 14 && (v.righe || []).some(r => r.consegnato));
      if (vv.length) parti.push(`${vv.length === 1 ? "1 cliente deve" : vv.length + " clienti devono"} pagarti ${euro(somma(vv, v => calcolaVendita(v, indice).totale))}`); }
    if (p.ordinare) { const n = vendite.flatMap(v => (v.righe || []).filter(rigaDaOrdinare)).length;
      if (n && i % 3 === 0) parti.push(`${n === 1 ? "1 prodotto da ordinare" : n + " prodotti da ordinare"}`); }
    if (p.ricontatti) { const n = daRicontattare(clienti, venditeComeOrdini(vendite), g, Number(impostazioni.giorniRicontatto) || 0).length;
      if (n) parti.push(`${n === 1 ? "1 cliente da sentire" : n + " clienti da sentire"}`); }
    if (parti.length) lista.push({ id: `riep:${g}`, quando: quando(g), titolo: "Oggi da fare", testo: parti.join(" · ") });
  }
  // nuovo livello raggiunto nel periodo: una notifica sola per livello
  const L = statoLivello();
  if (p.livelli !== false && L.nome) { const ora = new Date(); ora.setMinutes(0, 0, 0);
    lista.push({ id: `livello:${L.chiave}:${L.nome}`, quando: ora.getTime(), titolo: `Livello ${L.nome} raggiunto`,
      testo: `Hai ordinato ${euro(L.speso)} a Yves Rocher (a prezzo di vendita) ${L.nomePeriodo === "da sempre" ? "in tutto" : "nel periodo " + L.nomePeriodo}.${L.prossimo ? ` Mancano ${euro(L.mancano)} al livello ${L.prossimo[0]}.` : ""}` }); }
  // vicina al livello successivo verso fine trimestre
  if (p.livelli !== false && L.prossimo && L.mancano <= L.prossimo[1] * VICINO) {
    for (const meno of [21, 14, 7, 3]) {
      const g = piu(L.fine, -meno); if (g < oggiIso) continue;
      lista.push({ id: `vicino:${L.chiave}:${L.prossimo[0]}:${meno}`, quando: quando(g), titolo: `Sei vicina al livello ${L.prossimo[0]}`,
        testo: `Mancano ${meno} giorni alla fine del trimestre e ti servono circa ${euro(L.mancano)} di ordini a Yves Rocher. Apri l'app per il dato aggiornato.` });
    }
  }
  // soglia superata nel mese corrente: una notifica sola (il Worker non la rimanda)
  const sg = sogliaAcquisti(), meseOra = oggiIso.slice(0, 7), spesoOra = spesoMese(meseOra);
  if (p.soglia !== false && sg && spesoOra >= sg) {
    const ora = new Date(); ora.setMinutes(0, 0, 0);
    lista.push({ id: `soglia:${meseOra}:${sg}`, quando: ora.getTime(), titolo: "Soglia acquisti superata",
      testo: `Questo mese hai speso ${euro(spesoOra)} in acquisti Yves Rocher: oltre ${euro(sg)} paghi anche la tassa.` });
  }
  return lista.filter(x => x.quando > Date.now() - 3600000);
}
let timerProgramma;
function programmaNotificheTraPoco() { clearTimeout(timerProgramma); timerProgramma = setTimeout(() => programmaNotifiche(false), 4000); }
async function programmaNotifiche(forza) {
  if (!uid || !impostazioni.pushToken) return;
  if (!(await leggiWorkerUrl())) return;
  const promemoria = calcolaPromemoria();
  const firma = JSON.stringify(promemoria);
  let ultima = null; try { ultima = localStorage.getItem("ultimiPromemoria"); } catch {}
  if (!forza && ultima === firma) return;
  try { await chiamaWorker("/programma", { utente: uid, token: impostazioni.pushToken, promemoria }); try { localStorage.setItem("ultimiPromemoria", firma); } catch {} } catch {}
}

// ---------- App installabile ----------
// Aggiornamenti: controlla subito e ogni volta che l'app torna in primo piano; quando arriva la versione nuova ricarica da sola
if ("serviceWorker" in navigator) {
  const cePrima = !!navigator.serviceWorker.controller; let ricaricata = false;
  navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then(reg => {
    reg.update().catch(() => {});
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
  });
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (cePrima && !ricaricata) { ricaricata = true; location.reload(); } });
}
