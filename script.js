// ============================================================
// Family Secret Santa - behaviour (Firebase Realtime Database version)
//
// Where the data lives (Realtime Database, one big tree of data):
//   people/<id>    -> { name, order }                        one entry per person (organizer edits)
//   hat            -> { round, taken: {id: true}, drew: {personId: uid} }
//                     the shared hat: which names are gone, who has drawn
//   results/<uid>  -> { me, secret, round }                  MY private slip (only I can read it;
//                                                            "secret" is the drawn name, disguised)
//
// Everyone is signed in "anonymously" (no account needed) so each
// browser gets its own id (uid). The organizer signs in with an email and
// password (an account made by hand in the Firebase console).
// ============================================================

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {
  getAuth, signInAnonymously, onAuthStateChanged,
  signInWithEmailAndPassword, signOut,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {
  getDatabase, ref, onValue, set, update, remove, runTransaction,
} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-database.js";
import { firebaseConfig } from "./firebase-config.js";

// ---------- Small helpers ----------

function $(id) {
  return document.getElementById(id);
}

// Makes text safe to put inside HTML (so a name like "<b>" can't break the page)
function esc(text) {
  const swaps = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
  return String(text ?? "").replace(/[&<>"']/g, (c) => swaps[c]);
}

function showMessage(text) {
  $("msg").textContent = text || "";
}

// Disguises a drawn name before saving it, so nobody (not even the organizer
// looking in the Firebase console) can spot who got whom at a glance.
// It's a disguise against accidental spoilers, not a real lock.
function hideName(id) {
  const noise = Math.random().toString(36).slice(2, 8);
  return btoa(noise + ":" + id).split("").reverse().join("");
}

function unhideName(secret) {
  try {
    const text = atob(String(secret).split("").reverse().join(""));
    return text.slice(text.indexOf(":") + 1);
  } catch (e) {
    return null;
  }
}

// ---------- State (everything the page knows right now) ----------

let db = null;          // the Realtime Database
let auth = null;        // Firebase sign-in
let uid = null;         // the id of this browser / person
let isAdmin = false;    // true once the organizer signed in with Google
let people = [];        // [{ id, name, order }, ...]
let hat = { round: 1, taken: {}, drew: {} };
let myData = {};        // my private slip: { me, target, round }
let busy = false;       // true while a draw or save is happening
let editId = null;      // which person the organizer is editing
let justDrew = false;   // true right after a draw, to play the unfold animation
let problem = "";       // a message to show instead of the page (setup problems)

// We wait until all three kinds of data have loaded before showing anything
const loaded = { people: false, hat: false, mine: false };

function findPerson(id) {
  return people.find((p) => p.id === id);
}

function nameOf(id) {
  return findPerson(id)?.name || "Someone";
}

function isTaken(id) {
  return !!hat.taken[id];
}

// ---------- Drawing the slips in the hat ----------

function drawSlips() {
  const namesLeft = people.filter((p) => !isTaken(p.id)).length;
  const slipCount = Math.min(namesLeft, 9); // never draw more than 9 slips
  let svg = "";

  for (let i = 0; i < slipCount; i++) {
    // Spread the slips across the hat opening with slightly different heights and tilts
    const x = 128 + (slipCount < 2 ? 72 : i * (144 / (slipCount - 1)));
    const y = 48 + ((i * 37) % 5) * 8;
    const tilt = ((i * 53) % 25) - 12;
    svg += `
      <g transform="rotate(${tilt} ${x} ${y + 40})">
        <rect x="${x - 15}" y="${y}" width="30" height="80" rx="3" fill="#fbf8f1"/>
        <path d="M${x - 8} ${y + 14}h16M${x - 8} ${y + 22}h12" stroke="#c9bfae" stroke-width="2"/>
      </g>`;
  }
  $("slips").innerHTML = svg;

  if (people.length === 0) {
    $("left").textContent = "The hat is empty for now";
  } else if (namesLeft === 1) {
    $("left").textContent = "1 name left in the hat";
  } else {
    $("left").textContent = namesLeft + " names left in the hat";
  }
}

// ---------- Which screen should I see? ----------
// "who"  -> I haven't said who I am yet
// "draw" -> I know who I am but haven't drawn
// "done" -> I've drawn, show my slip

function whichScreen() {
  if (!myData.me || !findPerson(myData.me)) return "who";

  const drewAs = hat.drew[myData.me];
  const slipStillValid =
    drewAs === uid &&
    myData.target &&
    myData.round === hat.round &&
    isTaken(myData.target);

  // The person I drew was removed from the list by the organizer -> draw again
  if (slipStillValid && !findPerson(myData.target)) return "redraw";

  if (slipStillValid) return "done";
  if (drewAs && drewAs !== uid) return "who"; // someone else already drew as this name
  return "draw";
}

// ---------- Draw the whole page from the state ----------

function render() {
  drawSlips();
  const stage = $("stage");

  if (problem) {
    stage.innerHTML = `<p class="note">${esc(problem)}</p>`;
    return;
  }

  // Still loading
  if (!(loaded.people && loaded.hat && loaded.mine)) {
    stage.innerHTML = "";
    renderAdmin();
    return;
  }

  // Nobody in the hat yet
  if (people.length === 0) {
    stage.innerHTML = isAdmin
      ? `<p class="note">Add the family below and the hat will fill up.</p>`
      : `<p class="note">The organizer hasn't put any names in the hat yet. Check back soon!</p>`;
    renderAdmin();
    return;
  }

  const screen = whichScreen();

  if (screen === "who") {
    const buttons = people.map((p) => {
      const claimedBySomeoneElse = hat.drew[p.id] && hat.drew[p.id] !== uid;
      return `<button type="button" data-me="${esc(p.id)}" ${claimedBySomeoneElse ? 'disabled title="Already taken"' : ""}>${esc(p.name)}</button>`;
    });
    stage.innerHTML = `
      <h2>First, who are you?</h2>
      <div class="who">${buttons.join("")}</div>`;
  }

  if (screen === "draw" || screen === "redraw") {
    const me = esc(nameOf(myData.me));
    const lead = screen === "redraw"
      ? "The person you drew isn't taking part anymore, so please draw again."
      : "Ready? You can't draw your own name.";
    stage.innerHTML = `
      <h2>Hi ${me}!</h2>
      <p class="lead">${lead}</p>
      <div class="btns" style="justify-content:center">
        <button type="button" id="drawBtn" ${busy ? "disabled" : ""}>${busy ? "Rummaging…" : "Reach into the hat"}</button>
      </div>
      <p><button type="button" class="linky" id="notMe">Not ${me}?</button></p>`;
  }

  if (screen === "done") {
    const target = findPerson(myData.target);
    stage.innerHTML = `
      <div class="slip ${justDrew ? "open" : ""}">
        <p class="to">${esc(nameOf(myData.me))}, you're Secret Santa for</p>
        <p class="nm">${esc(target?.name || "Someone")}</p>
      </div>
      <p class="note">Keep it secret! Come back to this page any time <b>on this same phone or computer</b> to see your slip again.</p>`;
    justDrew = false;
  }

  renderAdmin();
}

// ---------- Organizer section ----------

function renderAdmin() {
  $("admin").hidden = !isAdmin;
  if (isAdmin) $("organizerLogin").hidden = true;
  else if ($("loginForm").hidden) $("organizerLogin").hidden = false;
  if (!isAdmin) return;

  const total = people.length;
  const doneCount = people.filter((p) => hat.drew[p.id]).length;

  $("prog").innerHTML = total
    ? `<p style="margin:0"><b>${doneCount} of ${total}</b> have drawn</p>
       <div class="prog"><i style="width:${(doneCount / total) * 100}%"></i></div>`
    : "";

  $("list").innerHTML = people.map((p) => `
    <div class="row">
      <div>
        <b>${esc(p.name)}</b>
        <span class="tag ${hat.drew[p.id] ? "done" : ""}">${hat.drew[p.id] ? "has drawn" : "not drawn yet"}</span>
      </div>
      <div class="acts">
        ${hat.drew[p.id] ? `<button type="button" class="ghost small" data-redo="${esc(p.id)}">Let draw again</button>` : ""}
        <button type="button" class="ghost small" data-edit="${esc(p.id)}">Edit</button>
        <button type="button" class="ghost small" data-del="${esc(p.id)}">Remove</button>
      </div>
    </div>`).join("");
}

// Turns "Aunt May" into "aunt-may" (and "aunt-may-2" if that's taken)
function makeId(name) {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "p";
  let id = base;
  let n = 2;
  while (findPerson(id) && id !== editId) {
    id = base + "-" + n++;
  }
  return id;
}

// ---------- Saving my private slip ----------

async function saveMine(data) {
  myData = data;
  await set(ref(db, "results/" + uid), data);
}

// "Who are you?" -> I tapped my name
async function chooseMe(personId) {
  if (busy) return;
  if (hat.drew[personId] && hat.drew[personId] !== uid) {
    showMessage("That name has already been claimed.");
    return;
  }
  busy = true;
  showMessage("");
  try {
    await saveMine({ me: personId });
  } catch (e) {
    showMessage("Could not save that. Please try again.");
  }
  busy = false;
  render();
}

// ---------- The draw! ----------
// A "transaction" reads the hat and changes it in one go. If two people
// draw at the same moment, Firebase makes one of them try again with the
// newest hat, so the same name can never be drawn twice.

async function drawName() {
  if (busy) return;
  busy = true;
  showMessage("");
  render();

  // Restart the wiggle animation
  const hatPic = $("hat");
  hatPic.classList.remove("shake");
  void hatPic.getBoundingClientRect(); // forces the browser to notice the removal
  hatPic.classList.add("shake");

  const me = myData.me;
  let pick = null;      // the name drawn (set inside the transaction)
  let round = 1;
  let failReason = "";  // why the draw stopped, if it did

  try {
    const result = await runTransaction(ref(db, "hat"), (current) => {
      // This function may run more than once (Firebase re-runs it if the
      // hat changed meanwhile), so it must start fresh every time.
      pick = null;
      failReason = "";

      const h = current || {};
      round = h.round || 1;
      const takenNow = h.taken || {};
      const drewNow = h.drew || {};

      if (drewNow[me] && drewNow[me] !== uid) {
        failReason = "claimed";
        return; // returning nothing cancels the transaction
      }

      // Names I can draw: still in the hat and not me
      let options = people
        .filter((p) => !takenNow[p.id] && p.id !== me)
        .map((p) => p.id);

      // If only ONE other person still has to draw, and their name is in the hat,
      // I must take it - otherwise they'd be left with only their own name.
      const othersWaiting = people.filter((p) => !drewNow[p.id] && p.id !== me).map((p) => p.id);
      if (othersWaiting.length === 1 && options.includes(othersWaiting[0])) {
        options = [othersWaiting[0]];
      }

      if (options.length === 0) {
        failReason = people.some((p) => !takenNow[p.id]) ? "onlyme" : "empty";
        return;
      }

      // Pick a random slip
      pick = options[Math.floor(Math.random() * options.length)];

      return {
        round: round,
        taken: { ...takenNow, [pick]: true },
        drew: { ...drewNow, [me]: uid },
      };
    });

    if (result.committed && pick) {
      // Save my slip, disguised (see hideName)
      await set(ref(db, "results/" + uid), { me: me, secret: hideName(pick), round: round });
      myData = { me: me, target: pick, round: round };
      justDrew = true;
    } else if (failReason === "claimed") {
      showMessage("Someone already drew as " + nameOf(me) + ".");
    } else if (failReason === "onlyme") {
      showMessage("Only your own name is left in the hat! Ask the organizer to start over.");
    } else if (failReason === "empty") {
      showMessage("The hat is empty!");
    }
  } catch (e) {
    showMessage("The hat got stuck. Please try again.");
  }

  busy = false;
  render();
}

// ---------- Clicks on the main area ----------

$("stage").addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (!button) return;

  if (button.dataset.me) {
    chooseMe(button.dataset.me);
  } else if (button.id === "drawBtn") {
    drawName();
  } else if (button.id === "notMe") {
    saveMine({}).catch(() => {});
    render();
  }
});

// ---------- Organizer: sign in with email + password ----------

// "Organizer sign in" link -> show the form
$("organizerLogin").addEventListener("click", () => {
  $("loginForm").hidden = false;
  $("organizerLogin").hidden = true;
  $("loginEmail").focus();
});

$("loginCancel").addEventListener("click", () => {
  $("loginForm").hidden = true;
  $("organizerLogin").hidden = false;
});

$("loginForm").addEventListener("submit", async (event) => {
  event.preventDefault(); // stop the browser from reloading the page
  const email = $("loginEmail").value.trim();
  const password = $("loginPass").value;
  showMessage("Signing in…");
  try {
    const result = await signInWithEmailAndPassword(auth, email, password);
    $("loginForm").reset();
    $("loginForm").hidden = true;
    showMessage("");
    handleUser(result.user);
  } catch (e) {
    if (e.code === "auth/invalid-credential" || e.code === "auth/wrong-password" ||
        e.code === "auth/user-not-found" || e.code === "auth/invalid-email") {
      showMessage("Wrong email or password.");
    } else if (e.code === "auth/operation-not-allowed") {
      showMessage("Email/Password sign-in is turned off in Firebase (Authentication → Sign-in method).");
    } else if (e.code === "auth/too-many-requests") {
      showMessage("Too many tries. Wait a few minutes and try again.");
    } else {
      // Show the error code so we can tell what went wrong
      showMessage("Sign-in did not work (" + (e.code || e.message) + ").");
    }
  }
});

// Sign out -> back to being an anonymous family member
$("signOutBtn").addEventListener("click", async () => {
  await signOut(auth); // onAuthStateChanged then signs in anonymously again
  showMessage("Signed out.");
});

// ---------- Organizer: edit / remove ----------

$("list").addEventListener("click", async (event) => {
  const button = event.target.closest("button");
  if (!button) return;

  if (button.dataset.edit) {
    const p = findPerson(button.dataset.edit);
    editId = p.id;
    $("pName").value = p.name;
    $("formTitle").textContent = "Edit " + p.name;
    $("saveBtn").textContent = "Save changes";
    $("cancelEdit").hidden = false;
    $("pName").focus();
  }

  if (button.dataset.redo) {
    // Lets this person draw again (e.g. the name they drew was removed).
    // First click shows a warning, second click does it.
    if (button.dataset.sure) {
      try {
        await remove(ref(db, "hat/drew/" + button.dataset.redo));
        showMessage(nameOf(button.dataset.redo) + " can draw again now.");
      } catch (e) {
        showMessage("Could not do that. Please try again.");
      }
    } else {
      button.dataset.sure = "1";
      button.textContent = "Sure? Only if their name was removed";
    }
  }

  if (button.dataset.del) {
    // First click asks "Really remove?", second click removes
    if (button.dataset.sure) {
      try {
        await remove(ref(db, "people/" + button.dataset.del));
      } catch (e) {
        showMessage("Could not remove. Only the organizer can change the list.");
      }
    } else {
      button.dataset.sure = "1";
      button.textContent = "Really remove?";
    }
  }
});

function resetForm() {
  editId = null;
  $("addForm").reset();
  $("formTitle").textContent = "Add a person";
  $("saveBtn").textContent = "Add to the hat";
  $("cancelEdit").hidden = true;
}

$("cancelEdit").addEventListener("click", resetForm);

// ---------- Organizer: add / save a person ----------

$("addForm").addEventListener("submit", async (event) => {
  event.preventDefault(); // stop the browser from reloading the page

  const name = $("pName").value.trim();
  if (!name) {
    $("pName").focus();
    return;
  }

  try {
    if (editId) {
      await update(ref(db, "people/" + editId), { name: name });
    } else {
      await set(ref(db, "people/" + makeId(name)), { name: name, order: Date.now() });
    }
    resetForm();
  } catch (e) {
    showMessage("Could not save. Only the organizer can change the list.");
  }
});

// ---------- Organizer: start over ----------
// Empties the hat and starts a new "round", so everyone's old slip stops counting.

$("resetBtn").addEventListener("click", () => { $("resetBox").hidden = false; });
$("resetNo").addEventListener("click", () => { $("resetBox").hidden = true; });

$("resetYes").addEventListener("click", async () => {
  $("resetBox").hidden = true;
  try {
    await set(ref(db, "hat"), { round: (hat.round || 1) + 1 });
    showMessage("Every name is back in the hat.");
  } catch (e) {
    showMessage("Could not reset. Please try again.");
  }
});

// ---------- Connect to Firebase and listen for changes ----------

let listening = false;

function startListening() {
  if (listening) return;
  listening = true;

  // Family list - re-draws whenever the organizer changes it
  onValue(ref(db, "people"), (snap) => {
    const all = snap.val() || {};
    people = Object.keys(all)
      .map((id) => ({ id: id, ...all[id] }))
      .sort((a, b) => (a.order || 0) - (b.order || 0));
    loaded.people = true;
    render();
  }, () => { problem = "Could not load the family list."; render(); });

  // The shared hat - re-draws whenever anyone draws
  onValue(ref(db, "hat"), (snap) => {
    const h = snap.val() || {};
    hat = { round: h.round || 1, taken: h.taken || {}, drew: h.drew || {} };
    loaded.hat = true;
    render();
  }, () => { problem = "Could not load the hat."; render(); });
}

let stopMine = null;

function listenToMine() {
  if (stopMine) stopMine(); // stop listening to the old account's slip
  stopMine = onValue(ref(db, "results/" + uid), (snap) => {
    if (!busy) {
      const d = snap.val() || {};
      myData = { me: d.me, round: d.round, target: d.secret ? unhideName(d.secret) : null };
    }
    loaded.mine = true;
    render();
  }, () => { myData = {}; loaded.mine = true; render(); });
}

function start() {
  render(); // show the empty hat straight away

  if (!firebaseConfig.apiKey || firebaseConfig.apiKey === "PASTE_HERE" ||
      !firebaseConfig.databaseURL || firebaseConfig.databaseURL === "PASTE_HERE") {
    problem = "Almost there! Paste your Firebase settings (including databaseURL) into firebase-config.js.";
    render();
    return;
  }

  const app = initializeApp(firebaseConfig);
  db = getDatabase(app);
  auth = getAuth(app);

  // Runs on page load and whenever someone signs in or out
  onAuthStateChanged(auth, (user) => {
    if (!user) {
      // Nobody signed in yet: sign in anonymously (no account, no password)
      signInAnonymously(auth).catch(() => {
        problem = "Could not connect. Check your internet and reload the page.";
        render();
      });
      return;
    }
    handleUser(user);
  });
}

// Updates the page for whoever is signed in now
function handleUser(user) {
  const uidChanged = uid !== user.uid;
  uid = user.uid;
  // Anyone signed in with email + password sees the organizer tools.
  // The security rules make sure only YOUR email can actually change anything.
  isAdmin = !user.isAnonymous;

  startListening();
  if (uidChanged) {
    loaded.mine = false;
    listenToMine();
  }
  render();
}

start();
