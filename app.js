const CLASSES = [
  "PG",
  "PP1",
  "PP2",
  "Grade 1",
  "Grade 2",
  "Grade 3",
  "Grade 4",
  "Grade 5",
  "Grade 6",
  "Grade 7",
  "Grade 8",
  "Grade 9",
];

const FEE_DEFAULTS = {
  "2026": {
    "Term 1": {
      "PG": 15000,
      "PP1": 15500,
      "PP2": 15500,
      "Grade 1": 18000,
      "Grade 2": 18500,
      "Grade 3": 18000,
      "Grade 4": 19000,
      "Grade 5": 19000,
      "Grade 6": 19000,
      "Grade 7": 22500,
      "Grade 8": 22500,
      "Grade 9": 22500,
    },
  },
};

const STORAGE_KEYS = {
  students: "school_register_students",
  attendance: "school_register_attendance",
  fees: "school_register_fees",
  reportsSubtab: "school_register_reports_subtab",
  holidays: "school_register_holidays",
};

const state = {
  students: [],
  attendance: {},
  fees: {
    plans: {},
    adjustments: {},
    payments: [],
  },
  holidays: [],
};

const $ = (id) => document.getElementById(id);
const SEED = window.__SEED__ || null;
const APP_CONFIG = window.APP_CONFIG || {};
const supabaseClient = window.supabase && APP_CONFIG.supabaseUrl && APP_CONFIG.supabaseAnonKey
  ? window.supabase.createClient(APP_CONFIG.supabaseUrl, APP_CONFIG.supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        storage: window.localStorage,
      },
    })
  : null;
let cloudReady = false;
let syncTimer = null;
let syncing = false;
let suspendSync = false;
let currentStudentId = null;
let currentUserEmail = null;
let pinRole = null;
const PIN_ROLE_KEY = "stepshub_pin_role";

// Always start with the student modal hidden (defensive for cached UI)
(() => {
  const modal = document.getElementById("studentModal");
  if (modal) modal.classList.add("hidden");
})();

function isAdminUser() {
  if (APP_CONFIG.usePinAuth) {
    return pinRole === "admin";
  }
  const admins = (APP_CONFIG.adminEmails || []).map((e) => e.toLowerCase());
  return currentUserEmail ? admins.includes(currentUserEmail.toLowerCase()) : false;
}

function setAdminVisibility() {
  const isAdmin = isAdminUser();
  document.querySelectorAll(".admin-only").forEach((el) => {
    el.style.display = isAdmin ? "" : "none";
  });
}

function setAuthButton(label, onClick) {
  const btn = $("authToggleBtn");
  if (!btn) return;
  btn.textContent = label;
  btn.onclick = onClick;
}

function loadPinRole() {
  pinRole = localStorage.getItem(PIN_ROLE_KEY);
}

function setPinRole(role) {
  pinRole = role;
  if (role) {
    localStorage.setItem(PIN_ROLE_KEY, role);
  } else {
    localStorage.removeItem(PIN_ROLE_KEY);
  }
}

function initPinAuth() {
  loadPinRole();
  if (pinRole) {
    document.body.classList.remove("requires-auth");
    hideLaunchOverlay();
    setAuthButton("Log Out", handlePinLogout);
  } else {
    document.body.classList.add("requires-auth");
    showLaunchOverlay(true);
    setAuthButton("Sign In", () => showLaunchOverlay(true));
  }
  setAdminVisibility();
}

function handlePinLogin() {
  const pin = $("authPin")?.value?.trim();
  if (!pin) {
    setAuthStatus("Enter PIN to continue.", true);
    return;
  }
  if (pin === String(APP_CONFIG.adminPin)) {
    setPinRole("admin");
  } else if (pin === String(APP_CONFIG.userPin)) {
    setPinRole("user");
  } else {
    setAuthStatus("Invalid PIN.", true);
    return;
  }
  setAuthStatus("");
  document.body.classList.remove("requires-auth");
  hideLaunchOverlay();
  setAuthButton("Log Out", handlePinLogout);
  setAdminVisibility();
}

function handlePinLogout() {
  setPinRole(null);
  setAuthStatus("Logged out.");
  document.body.classList.add("requires-auth");
  showLaunchOverlay(true);
  setAuthButton("Sign In", () => showLaunchOverlay(true));
  setAdminVisibility();
}

function setAuthStatus(message, isError = false) {
  const el = $("authStatus");
  if (!el) return;
  el.textContent = message || "";
  el.style.color = isError ? "#b42318" : "inherit";
}

function setAuthErrorPanel(err) {
  const panel = $("authErrorPanel");
  if (!panel) return;
  if (!err) {
    panel.style.display = "none";
    panel.textContent = "";
    return;
  }
  panel.style.display = "block";
  panel.textContent = typeof err === "string" ? err : JSON.stringify(err, null, 2);
}

function setCloudStatus(label, isOnline = false) {
  const el = $("cloudStatus");
  if (!el) return;
  el.textContent = label;
  el.style.background = isOnline ? "#0f7b42" : "#083a63";
}

function loadState() {
  const studentsRaw = localStorage.getItem(STORAGE_KEYS.students);
  const attendanceRaw = localStorage.getItem(STORAGE_KEYS.attendance);
  const feesRaw = localStorage.getItem(STORAGE_KEYS.fees);
  const holidaysRaw = localStorage.getItem(STORAGE_KEYS.holidays);

  if (!studentsRaw && SEED?.students?.length) {
    state.students = SEED.students;
    saveStudents();
  } else {
    state.students = studentsRaw ? JSON.parse(studentsRaw) : [];
  }

  state.attendance = attendanceRaw ? JSON.parse(attendanceRaw) : {};
  state.holidays = holidaysRaw ? JSON.parse(holidaysRaw) : [];
  if (!feesRaw && SEED?.fees) {
    state.fees = SEED.fees;
    saveFees();
  } else {
    state.fees = feesRaw
      ? JSON.parse(feesRaw)
      : { plans: {}, adjustments: {}, payments: [] };
  }
  if (!state.fees.adjustments) state.fees.adjustments = {};

  // Migration: normalize Play Group to PG
  state.students = state.students.map((s) =>
    s.className === "Play Group" ? { ...s, className: "PG" } : s
  );
  Object.keys(state.attendance || {}).forEach((date) => {
    if (state.attendance[date] && state.attendance[date]["Play Group"]) {
      state.attendance[date]["PG"] = state.attendance[date]["Play Group"];
      delete state.attendance[date]["Play Group"];
    }
  });
}

function saveStudents() {
  localStorage.setItem(STORAGE_KEYS.students, JSON.stringify(state.students));
  scheduleSync();
}

function saveAttendance() {
  localStorage.setItem(STORAGE_KEYS.attendance, JSON.stringify(state.attendance));
  scheduleSync();
}

function saveFees() {
  localStorage.setItem(STORAGE_KEYS.fees, JSON.stringify(state.fees));
  scheduleSync();
}

function saveHolidays() {
  localStorage.setItem(STORAGE_KEYS.holidays, JSON.stringify(state.holidays));
}

function scheduleSync() {
  if (!cloudReady || suspendSync) return;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    pushCloudData().catch(() => {});
  }, 600);
}

async function pushCloudData() {
  if (!cloudReady || syncing) return;
  syncing = true;
  setCloudStatus("Syncing…", true);
  const payload = {
    id: 1,
    data: {
      students: state.students,
      attendance: state.attendance,
      fees: state.fees,
    },
    updated_at: new Date().toISOString(),
  };
  const { error } = await supabaseClient
    .from("school_data")
    .upsert(payload, { onConflict: "id" });
  syncing = false;
  if (error) {
    setCloudStatus("Sync failed", false);
  } else {
    setCloudStatus("Synced", true);
  }
}

async function pullCloudData() {
  const { data, error } = await supabaseClient
    .from("school_data")
    .select("data")
    .eq("id", 1)
    .single();
  if (error && error.code !== "PGRST116") {
    return false;
  }
  if (data && data.data) {
    suspendSync = true;
    state.students = data.data.students || [];
    state.attendance = data.data.attendance || {};
    state.fees = data.data.fees || { plans: {}, adjustments: {}, payments: [] };
    saveStudents();
    saveAttendance();
    saveFees();
    suspendSync = false;
    return true;
  }
  return false;
}

async function initCloud() {
  if (!supabaseClient) {
    setCloudStatus("Offline", false);
    setAdminVisibility();
    showLaunchOverlay(true);
    setAuthStatus("Auth unavailable. Please refresh or try another browser.", true);
    setAuthErrorPanel("Supabase client not initialized. Check network or config.js.");
    return;
  }

  const { data: sessionData } = await supabaseClient.auth.getSession();
  if (APP_CONFIG.requireLoginEachTime && sessionData?.session) {
    try {
      await supabaseClient.auth.signOut();
    } catch (_) {
      // ignore
    }
  }
  const { data: sessionData2 } = await supabaseClient.auth.getSession();
  if (sessionData2?.session) {
    currentUserEmail = sessionData2.session.user?.email || null;
    setCloudStatus("Connected", true);
    cloudReady = true;
    setAuthButton("Log Out", handleSignOut);
    setAdminVisibility();
    const loaded = await pullCloudData();
    if (!loaded) {
      await pushCloudData();
    }
    document.body.classList.remove("requires-auth");
    hideLaunchOverlay();
    setAuthStatus("");
    setAuthErrorPanel("");
  } else {
    currentUserEmail = null;
    setCloudStatus("Sign in", false);
    setAuthButton("Sign In", () => toggleAuthPanel(true));
    setAdminVisibility();
    document.body.classList.add("requires-auth");
    showLaunchOverlay(true);
    closeStudentModal();
    setAuthStatus("Please sign in to continue.");
    setAuthErrorPanel("");
  }
}

function toggleAuthPanel(forceOpen = null) {
  const panel = $("authPanel");
  if (!panel) return;
  const isOpen = panel.classList.contains("active");
  const next = forceOpen === null ? !isOpen : forceOpen;
  panel.classList.toggle("active", next);
}

async function handleSignIn() {
  if (!supabaseClient) return;
  const email = $("authEmail").value.trim();
  const password = $("authPassword").value;
  if (!email || !password) return;
  const { error } = await supabaseClient.auth.signInWithPassword({ email, password });
  if (error) {
    setAuthStatus("Sign in failed. Check your email and password.", true);
    setAuthErrorPanel(error);
    return;
  }
  toggleAuthPanel(false);
  cloudReady = true;
  setCloudStatus("Connected", true);
  currentUserEmail = email;
  setAuthButton("Log Out", handleSignOut);
  setAdminVisibility();
  await pullCloudData();
  renderStudents();
  renderAttendance();
  renderFees();
  renderReport();
  renderHolidays();
  renderFeesArrearsSummary();
  renderTopDebtors();
  document.body.classList.remove("requires-auth");
  hideLaunchOverlay();
  setAuthStatus("");
  setAuthErrorPanel("");
}

async function handleSignUp() {
  if (!supabaseClient) return;
  const email = $("authEmail").value.trim();
  const password = $("authPassword").value;
  if (!email || !password) return;
  const { error } = await supabaseClient.auth.signUp({ email, password });
  if (error) {
    alert("Sign up failed.");
    return;
  }
  alert("Account created. Check your email to confirm, then sign in.");
}

async function handleSignOut() {
  if (!supabaseClient) return;
  await supabaseClient.auth.signOut();
  cloudReady = false;
  currentUserEmail = null;
  setCloudStatus("Sign in", false);
  setAuthButton("Sign In", () => toggleAuthPanel(true));
  setAdminVisibility();
  document.body.classList.add("requires-auth");
  showLaunchOverlay(true);
  setAuthStatus("Signed out.");
}

function forceSignOut() {
  localStorage.clear();
  if (supabaseClient) {
    supabaseClient.auth.signOut().catch(() => {});
  }
  cloudReady = false;
  currentUserEmail = null;
  setCloudStatus("Sign in", false);
  setAuthButton("Sign In", () => toggleAuthPanel(true));
  setAdminVisibility();
  document.body.classList.add("requires-auth");
  showLaunchOverlay(true);
  setAuthStatus("Signed out. Please sign in again.");
}

function showLaunchOverlay(showAuth) {
  const overlay = $("launchOverlay");
  if (!overlay) return;
  overlay.classList.remove("hidden");
  overlay.classList.toggle("show-auth", !!showAuth);
  if ($("authPanel")) $("authPanel").classList.toggle("active", !!showAuth);
}

function hideLaunchOverlay() {
  const overlay = $("launchOverlay");
  if (!overlay) return;
  overlay.style.animation = "fadeOut 0.8s ease forwards";
  overlay.style.animationDelay = "2.4s";
  setTimeout(() => {
    overlay.classList.add("hidden");
    overlay.classList.remove("show-auth");
    if ($("authPanel")) $("authPanel").classList.remove("active");
    overlay.style.animation = "";
    overlay.style.animationDelay = "";
  }, 3400);
}

function setUpSelects() {
  const attendanceClass = $("attendanceClass");
  const studentClass = $("studentClass");
  const filterClass = $("filterClass");
  const reportClass = $("reportClass");
  const feesStudent = $("feesStudent");
  const dashClass = $("dashClass");

  const options = CLASSES.map((c) => `<option value="${c}">${c}</option>`).join("");
  attendanceClass.innerHTML = options;
  studentClass.innerHTML = options;
  reportClass.innerHTML = `<option value="all">All Classes</option>` + options;
  filterClass.innerHTML = `<option value="all">All Classes</option>` + options;
  if (dashClass) {
    dashClass.innerHTML = `<option value="all">All Classes</option>` + options;
  }
  feesStudent.innerHTML = state.students
    .map((s) => `<option value="${s.id}">${s.name} (${s.adm})</option>`)
    .join("");
}

function todayISO() {
  return new Date().toISOString().slice(0, 10);
}

function isWeekend(dateIso) {
  const day = new Date(dateIso).getDay();
  return day === 0 || day === 6;
}

function isHoliday(dateIso) {
  return state.holidays.includes(dateIso);
}

function isSchoolDay(dateIso) {
  return !isWeekend(dateIso) && !isHoliday(dateIso);
}

function renderHolidays() {
  const list = $("holidayList");
  if (!list) return;
  if (state.holidays.length === 0) {
    list.innerHTML = `<div class="empty" style="display:block;">No holidays added.</div>`;
    return;
  }
  const rows = [...state.holidays].sort().map((d) => `
    <div class="card">
      <div>${d}</div>
      <div class="actions">
        <button data-holiday="${d}" class="danger">Remove</button>
      </div>
    </div>
  `);
  list.innerHTML = rows.join("");
}

function getAttendanceFor(date, className) {
  if (!state.attendance[date]) return {};
  if (!state.attendance[date][className]) return {};
  return state.attendance[date][className];
}

function setAttendanceFor(date, className, studentId, status) {
  if (!state.attendance[date]) state.attendance[date] = {};
  if (!state.attendance[date][className]) state.attendance[date][className] = {};
  if (status) {
    state.attendance[date][className][studentId] = status;
  } else {
    delete state.attendance[date][className][studentId];
  }
  saveAttendance();
}

function renderAttendance() {
  const date = $("attendanceDate").value;
  const className = $("attendanceClass").value;
  const list = $("attendanceList");
  const empty = $("attendanceEmpty");

  const students = state.students.filter((s) => s.className === className);
  const attendance = getAttendanceFor(date, className);

  if (students.length === 0) {
    list.innerHTML = "";
    empty.style.display = "block";
    return;
  }

  empty.style.display = "none";
  list.innerHTML = students
    .map((student) => {
      const status = attendance[student.id] || "unmarked";
      return `
        <div class="card">
          <div>
            <div><button class="linklike student-link" data-student-id="${student.id}"><strong>${student.name}</strong></button></div>
            <div class="meta">Adm: ${student.adm} • ${student.className}</div>
          </div>
          <div class="attendance-actions">
            <button data-id="${student.id}" data-status="present" class="${status === "present" ? "secondary" : ""}">Present</button>
            <button data-id="${student.id}" data-status="absent" class="${status === "absent" ? "danger" : ""}">Absent</button>
            <button data-id="${student.id}" data-status="clear">Clear</button>
          </div>
        </div>
      `;
    })
    .join("");
}

function renderStudents() {
  const list = $("studentsList");
  const empty = $("studentsEmpty");
  const classFilter = $("filterClass").value;
  const searchTerm = $("searchName").value.trim().toLowerCase();

  let students = [...state.students];
  if (classFilter !== "all") {
    students = students.filter((s) => s.className === classFilter);
  }
  if (searchTerm) {
    students = students.filter(
      (s) => s.name.toLowerCase().includes(searchTerm) || s.adm.toLowerCase().includes(searchTerm)
    );
  }

  if (students.length === 0) {
    list.innerHTML = "";
    empty.style.display = "block";
    return;
  }

  empty.style.display = "none";
  list.innerHTML = students
    .map(
      (student) => `
      <div class="card">
        <div>
          <div><button class="linklike student-link" data-student-id="${student.id}"><strong>${student.name}</strong></button></div>
          <div class="meta">Adm: ${student.adm} • ${student.className}</div>
        </div>
        <div class="actions">
          <button data-action="edit" data-id="${student.id}" class="secondary">Edit</button>
          <button data-action="delete" data-id="${student.id}" class="danger">Delete</button>
        </div>
      </div>
    `
    )
    .join("");

  // Refresh fees student dropdown to reflect latest list
  const feesStudent = $("feesStudent");
  feesStudent.innerHTML = state.students
    .map((s) => `<option value="${s.id}">${s.name} (${s.adm})</option>`)
    .join("");
}

function getDateRange(period, refDate, termFrom, termTo) {
  const d = new Date(refDate);
  if (period === "week") {
    const day = (d.getDay() + 6) % 7; // Monday=0
    const start = new Date(d);
    start.setDate(d.getDate() - day);
    const end = new Date(start);
    end.setDate(start.getDate() + 6);
    return { start, end };
  }
  if (period === "month") {
    const start = new Date(d.getFullYear(), d.getMonth(), 1);
    const end = new Date(d.getFullYear(), d.getMonth() + 1, 0);
    return { start, end };
  }
  if (period === "term") {
    return { start: new Date(termFrom), end: new Date(termTo) };
  }
  return { start: d, end: d };
}

const TERM_DATES_2026 = {
  term1: { start: "2026-01-06", end: "2026-03-27" },
  term2: { start: "2026-04-20", end: "2026-08-03" },
  term3: { start: "2026-08-24", end: "2026-10-23" },
};

function datesBetween(start, end) {
  const list = [];
  const cursor = new Date(start);
  while (cursor <= end) {
    list.push(cursor.toISOString().slice(0, 10));
    cursor.setDate(cursor.getDate() + 1);
  }
  return list;
}

function fillMissingPresent(startIso, endIso, skipWeekends = true, skipHolidays = true) {
  const note = skipWeekends || skipHolidays ? " (school days only)" : "";
  if (!confirm(`This will mark all unmarked students as PRESENT from ${startIso} to ${endIso}${note} for all classes. Continue?`)) {
    return;
  }
  const dates = datesBetween(new Date(startIso), new Date(endIso));
  dates.forEach((date) => {
    if (skipWeekends && isWeekend(date)) return;
    if (skipHolidays && isHoliday(date)) return;
    if (!state.attendance[date]) state.attendance[date] = {};
    state.students.forEach((student) => {
      const className = student.className;
      if (!state.attendance[date][className]) state.attendance[date][className] = {};
      if (state.attendance[date][className][student.id] === undefined) {
        state.attendance[date][className][student.id] = "present";
      }
    });
  });
  saveAttendance();
  renderAttendance();
  renderReport();
  renderDashboard();
}

function renderDashboard() {
  const period = $("dashPeriod").value;
  const refDate = $("dashDate").value || todayISO();
  const classFilter = $("dashClass").value;
  const feesYear = Number($("dashFeesYear").value);
  const feesTerm = $("dashFeesTerm").value;
  const termSelect = $("dashTermSelect") ? $("dashTermSelect").value : "term1";
  const preset = TERM_DATES_2026[termSelect];
  const termFrom = $("dashTermFrom").value || (preset ? preset.start : refDate);
  const termTo = $("dashTermTo").value || (preset ? preset.end : refDate);

  const { start, end } = getDateRange(period, refDate, termFrom, termTo);
  if (period === "term" && (!termFrom || !termTo)) return;

  const dates = datesBetween(start, end).filter(isSchoolDay);
  const students = classFilter === "all"
    ? state.students
    : state.students.filter((s) => s.className === classFilter);

  let present = 0;
  let absent = 0;
  let unmarked = 0;

  const byClass = {};
  students.forEach((student) => {
    if (!byClass[student.className]) {
      byClass[student.className] = { present: 0, absent: 0, unmarked: 0 };
    }
    dates.forEach((date) => {
      const status = getAttendanceFor(date, student.className)[student.id];
      if (status === "present") {
        present += 1;
        byClass[student.className].present += 1;
      } else if (status === "absent") {
        absent += 1;
        byClass[student.className].absent += 1;
      } else {
        unmarked += 1;
        byClass[student.className].unmarked += 1;
      }
    });
  });

  const totalMarked = present + absent;
  const rate = totalMarked === 0 ? 0 : Math.round((present / totalMarked) * 100);

  $("dashPresent").textContent = present.toLocaleString();
  $("dashAbsent").textContent = absent.toLocaleString();
  $("dashUnmarked").textContent = unmarked.toLocaleString();
  $("dashRate").textContent = `${rate}%`;

  // Fees headline metrics
  const feesStudents = classFilter === "all"
    ? state.students
    : state.students.filter((s) => s.className === classFilter);

  let totalExpected = 0;
  let totalPaid = 0;
  feesStudents.forEach((student) => {
    const storedExpected = getExpected(student.id, feesYear, feesTerm);
    const classDefault = getClassDefault(feesYear, feesTerm, student.className);
    const adjustments = getAdjustments(student.id, feesYear, feesTerm);
    const baseExpected = storedExpected || classDefault || 0;
    const expected = baseExpected + (adjustments.carry || 0) + (adjustments.extras || 0);
    const paid = sumPayments(student.id, feesYear, feesTerm);
    totalExpected += expected;
    totalPaid += paid;
  });
  const totalArrears = Math.max(totalExpected - totalPaid, 0);
  const feesPercent = totalExpected === 0 ? 0 : Math.round((totalPaid / totalExpected) * 100);

  // Weekly collected (based on reference week)
  const weekRange = getDateRange("week", refDate, termFrom, termTo);
  const weekDates = datesBetween(weekRange.start, weekRange.end);
  const weekSet = new Set(weekDates);
  const weeklyCollected = state.fees.payments
    .filter(
      (p) =>
        p.year === feesYear &&
        p.term === feesTerm &&
        weekSet.has(p.date) &&
        feesStudents.some((s) => s.id === p.studentId)
    )
    .reduce((sum, p) => sum + Number(p.amount || 0), 0);

  $("dashFeesWeek").textContent = `KES ${weeklyCollected.toLocaleString()}`;
  $("dashFeesPercent").textContent = `${feesPercent}%`;
  $("dashFeesArrears").textContent = `KES ${totalArrears.toLocaleString()}`;

  const summary = $("dashSummary");
  summary.innerHTML = `
    <h3>Attendance Summary</h3>
    <div>${start.toISOString().slice(0,10)} to ${end.toISOString().slice(0,10)} • ${period.toUpperCase()}</div>
    <table class="report-table">
      <thead>
        <tr>
          <th>Class</th>
          <th>Present</th>
          <th>Absent</th>
          <th>Unmarked</th>
        </tr>
      </thead>
      <tbody>
        ${Object.keys(byClass).length === 0 ? "<tr><td colspan=\"4\">No students found.</td></tr>" : ""}
        ${Object.keys(byClass)
          .map((cls) => `
            <tr>
              <td>${cls}</td>
              <td>${byClass[cls].present}</td>
              <td>${byClass[cls].absent}</td>
              <td>${byClass[cls].unmarked}</td>
            </tr>
          `)
          .join("")}
      </tbody>
    </table>
  `;
}

function getExpected(studentId, year, term) {
  return (
    state.fees.plans?.[studentId]?.[year]?.[term] ?? 0
  );
}

function getAdjustments(studentId, year, term) {
  return state.fees.adjustments?.[studentId]?.[year]?.[term] ?? { carry: 0, extras: 0 };
}

function setAdjustments(studentId, year, term, carry, extras) {
  if (!state.fees.adjustments[studentId]) state.fees.adjustments[studentId] = {};
  if (!state.fees.adjustments[studentId][year]) state.fees.adjustments[studentId][year] = {};
  state.fees.adjustments[studentId][year][term] = { carry, extras };
  saveFees();
}

function getClassDefault(year, term, className) {
  return FEE_DEFAULTS?.[String(year)]?.[term]?.[className] ?? 0;
}

function setExpected(studentId, year, term, amount) {
  if (!state.fees.plans[studentId]) state.fees.plans[studentId] = {};
  if (!state.fees.plans[studentId][year]) state.fees.plans[studentId][year] = {};
  state.fees.plans[studentId][year][term] = amount;
  saveFees();
}

function addPayment(studentId, year, term, amount, date, method) {
  state.fees.payments.push({
    id: crypto.randomUUID(),
    studentId,
    year,
    term,
    amount,
    date,
    method,
  });
  saveFees();
}

function sumPayments(studentId, year, term) {
  return state.fees.payments
    .filter((p) => p.studentId === studentId && p.year === year && p.term === term)
    .reduce((sum, p) => sum + Number(p.amount || 0), 0);
}

function sumPaymentsUpTo(studentId, year, term, cutoffIso) {
  return state.fees.payments
    .filter(
      (p) =>
        p.studentId === studentId &&
        p.year === year &&
        p.term === term &&
        p.date <= cutoffIso
    )
    .reduce((sum, p) => sum + Number(p.amount || 0), 0);
}

function endOfJanuaryIso(year) {
  return `${year}-01-31`;
}

function endOfFebruaryIso(year) {
  const isLeap = new Date(year, 1, 29).getMonth() === 1;
  return isLeap ? `${year}-02-29` : `${year}-02-28`;
}

function renderFees() {
  const feesStudent = $("feesStudent").value;
  const feesYear = Number($("feesYear").value);
  const feesTerm = $("feesTerm").value;
  const summary = $("feesSummary");
  const statement = $("statement");

  const student = state.students.find((s) => s.id === feesStudent);
  if (!student) {
    summary.innerHTML = "<p>No student selected.</p>";
    statement.innerHTML = "";
    return;
  }

  const storedExpected = getExpected(feesStudent, feesYear, feesTerm);
  const classDefault = getClassDefault(feesYear, feesTerm, student.className);
  const adjustments = getAdjustments(feesStudent, feesYear, feesTerm);
  const baseExpected = storedExpected || classDefault;
  const expected = baseExpected + (adjustments.carry || 0) + (adjustments.extras || 0);
  const paid = sumPayments(feesStudent, feesYear, feesTerm);
  const arrears = Math.max(expected - paid, 0);
  const janCutoff = endOfJanuaryIso(feesYear);
  const febCutoff = endOfFebruaryIso(feesYear);
  const requiredByJan = expected * 0.5;
  const requiredByFeb = expected;
  const paidByJan = sumPaymentsUpTo(feesStudent, feesYear, feesTerm, janCutoff);
  const paidByFeb = sumPaymentsUpTo(feesStudent, feesYear, feesTerm, febCutoff);
  const janShort = Math.max(requiredByJan - paidByJan, 0);
  const febShort = Math.max(requiredByFeb - paidByFeb, 0);

  $("feesExpected").value = storedExpected || classDefault || "";
  $("feesCarry").value = adjustments.carry || "";
  $("feesExtras").value = adjustments.extras || "";

  const defaultNote = storedExpected ? "" : (classDefault ? "<div class=\"meta\">Using class default for Term 1 2026.</div>" : "");

  summary.innerHTML = `
    <div><button class="linklike student-link" data-student-id="${student.id}"><strong>${student.name}</strong></button> (${student.adm}) • ${student.className}</div>
    <div>Year: ${feesYear} • ${feesTerm}</div>
    <div><strong>Base Expected:</strong> KES ${baseExpected.toLocaleString()}</div>
    <div><strong>Carry-Over:</strong> KES ${(adjustments.carry || 0).toLocaleString()}</div>
    <div><strong>Extras:</strong> KES ${(adjustments.extras || 0).toLocaleString()}</div>
    <div><strong>Total Expected:</strong> KES ${expected.toLocaleString()}</div>
    <div><strong>Paid:</strong> KES ${paid.toLocaleString()}</div>
    <div><strong>Arrears:</strong> KES ${arrears.toLocaleString()}</div>
    <div><strong>By ${janCutoff} (50%):</strong> Paid KES ${paidByJan.toLocaleString()} • Shortfall KES ${janShort.toLocaleString()}</div>
    <div><strong>By ${febCutoff} (100%):</strong> Paid KES ${paidByFeb.toLocaleString()} • Shortfall KES ${febShort.toLocaleString()}</div>
    ${defaultNote}
  `;

  const payments = state.fees.payments
    .filter((p) => p.studentId === feesStudent && p.year === feesYear && p.term === feesTerm)
    .sort((a, b) => a.date.localeCompare(b.date));

  statement.innerHTML = `
    <h3>Student Fee Statement</h3>
    <div><strong>${student.name}</strong> (${student.adm}) • ${student.className}</div>
    <div>Year: ${feesYear} • ${feesTerm}</div>
    <table class="report-table">
      <thead>
        <tr>
          <th>Date</th>
          <th>Method</th>
          <th>Amount (KES)</th>
        </tr>
      </thead>
      <tbody>
        ${payments.length === 0 ? "<tr><td colspan=\"3\">No payments yet.</td></tr>" : ""}
        ${payments
          .map(
            (p) => `
          <tr>
            <td>${p.date}</td>
            <td>${p.method}</td>
            <td>${Number(p.amount).toLocaleString()}</td>
          </tr>
        `
          )
          .join("")}
      </tbody>
    </table>
    <div class="statement-total">
      <div>Base Expected: KES ${baseExpected.toLocaleString()}</div>
      <div>Carry-Over: KES ${(adjustments.carry || 0).toLocaleString()}</div>
      <div>Extras: KES ${(adjustments.extras || 0).toLocaleString()}</div>
      <div>Total Expected: KES ${expected.toLocaleString()}</div>
      <div>Paid: KES ${paid.toLocaleString()}</div>
      <div>Arrears: KES ${arrears.toLocaleString()}</div>
    </div>
    <div class="statement-total">
      <div>By ${janCutoff} (50%): Paid KES ${paidByJan.toLocaleString()}</div>
      <div>Shortfall: KES ${janShort.toLocaleString()}</div>
    </div>
    <div class="statement-total">
      <div>By ${febCutoff} (100%): Paid KES ${paidByFeb.toLocaleString()}</div>
      <div>Shortfall: KES ${febShort.toLocaleString()}</div>
    </div>
  `;
}

function renderReport() {
  const container = $("reportSummary");
  const classFilter = $("reportClass").value;
  const from = $("reportFrom").value;
  const to = $("reportTo").value;

  if (!from || !to) {
    container.innerHTML = "<p>Select a date range to generate a report.</p>";
    return;
  }

  const fromDate = new Date(from);
  const toDate = new Date(to);
  if (fromDate > toDate) {
    container.innerHTML = "<p>Start date must be before end date.</p>";
    return;
  }

  const filteredStudents = classFilter === "all"
    ? state.students
    : state.students.filter((s) => s.className === classFilter);

  if (filteredStudents.length === 0) {
    container.innerHTML = "<p>No students match this filter.</p>";
    return;
  }

  const dayList = datesBetween(fromDate, toDate).filter(isSchoolDay);

  const rows = filteredStudents.map((student) => {
    let present = 0;
    let absent = 0;
    let unmarked = 0;

    dayList.forEach((date) => {
      const className = student.className;
      const entry = getAttendanceFor(date, className)[student.id];
      if (entry === "present") present += 1;
      else if (entry === "absent") absent += 1;
      else unmarked += 1;
    });

    return { student, present, absent, unmarked };
  });

  container.innerHTML = `
    <table class="report-table">
      <thead>
        <tr>
          <th>Student</th>
          <th>Class</th>
          <th>Present</th>
          <th>Absent</th>
          <th>Unmarked</th>
        </tr>
      </thead>
      <tbody>
        ${rows
          .map(
            ({ student, present, absent, unmarked }) => `
            <tr>
              <td><button class="linklike student-link" data-student-id="${student.id}">${student.name} (${student.adm})</button></td>
              <td>${student.className}</td>
              <td>${present}</td>
              <td>${absent}</td>
              <td>${unmarked}</td>
            </tr>
          `
          )
          .join("")}
      </tbody>
    </table>
  `;

  const termLabel = $("reportTermSelect")?.value || "";
  const meta = $("reportPrintMeta");
  if (meta) {
    meta.textContent = `Class: ${classFilter === "all" ? "All Classes" : classFilter} • ${termLabel.toUpperCase()} • ${from} to ${to}`;
  }

  // Attendance summary by class
  const classTotals = {};
  rows.forEach(({ student, present, absent, unmarked }) => {
    if (!classTotals[student.className]) {
      classTotals[student.className] = { present: 0, absent: 0, unmarked: 0 };
    }
    classTotals[student.className].present += present;
    classTotals[student.className].absent += absent;
    classTotals[student.className].unmarked += unmarked;
  });

  const summaryTable = `
    <h3>Attendance Summary</h3>
    <table class="report-table">
      <thead>
        <tr>
          <th>Class</th>
          <th>Present</th>
          <th>Absent</th>
          <th>Unmarked</th>
        </tr>
      </thead>
      <tbody>
        ${Object.keys(classTotals)
          .map(
            (cls) => `
          <tr>
            <td>${cls}</td>
            <td>${classTotals[cls].present}</td>
            <td>${classTotals[cls].absent}</td>
            <td>${classTotals[cls].unmarked}</td>
          </tr>
        `
          )
          .join("")}
      </tbody>
    </table>
  `;

  container.innerHTML += summaryTable;
}

function setReportTermDates() {
  const termKey = $("reportTermSelect")?.value || "term1";
  const preset = TERM_DATES_2026[termKey];
  if (!preset) return;
  $("reportFrom").value = preset.start;
  $("reportTo").value = preset.end;
}

function withPrintMode(modeClass, action) {
  document.body.classList.add(modeClass);
  if (modeClass === "print-report") {
    $("reportPrintHeader")?.classList.remove("hidden");
  }
  if (modeClass === "print-student") {
    $("studentPrintHeader")?.classList.remove("hidden");
  }
  const cleanup = () => {
    document.body.classList.remove(modeClass);
    $("reportPrintHeader")?.classList.add("hidden");
    $("studentPrintHeader")?.classList.add("hidden");
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
  action();
}

function renderFeesArrearsSummary() {
  const year = Number($("feesReportYear").value);
  const term = $("feesReportTerm").value;
  const container = $("feesArrearsSummary");

  if (!year) {
    container.innerHTML = "<p>Please enter a year for the fees summary.</p>";
    return;
  }

  const byClass = {};
  let totalExpected = 0;
  let totalBase = 0;
  let totalCarry = 0;
  let totalExtras = 0;
  let totalPaid = 0;
  let totalArrears = 0;
  let totalRequiredJan = 0;
  let totalPaidJan = 0;
  let totalRequiredFeb = 0;
  let totalPaidFeb = 0;
  const janCutoff = endOfJanuaryIso(year);
  const febCutoff = endOfFebruaryIso(year);

  state.students.forEach((student) => {
    const storedExpected = getExpected(student.id, year, term);
    const classDefault = getClassDefault(year, term, student.className);
    const adjustments = getAdjustments(student.id, year, term);
    const baseExpected = storedExpected || classDefault || 0;
    const expected = baseExpected + (adjustments.carry || 0) + (adjustments.extras || 0);
    const paid = sumPayments(student.id, year, term);
    const arrears = Math.max(expected - paid, 0);
    const requiredJan = expected * 0.5;
    const requiredFeb = expected;
    const paidJan = sumPaymentsUpTo(student.id, year, term, janCutoff);
    const paidFeb = sumPaymentsUpTo(student.id, year, term, febCutoff);

    totalBase += baseExpected;
    totalCarry += adjustments.carry || 0;
    totalExtras += adjustments.extras || 0;
    totalExpected += expected;
    totalPaid += paid;
    totalArrears += arrears;
    totalRequiredJan += requiredJan;
    totalPaidJan += paidJan;
    totalRequiredFeb += requiredFeb;
    totalPaidFeb += paidFeb;

    if (!byClass[student.className]) {
      byClass[student.className] = {
        baseExpected: 0,
        carry: 0,
        extras: 0,
        expected: 0,
        paid: 0,
        arrears: 0,
        requiredJan: 0,
        paidJan: 0,
        requiredFeb: 0,
        paidFeb: 0,
      };
    }
    byClass[student.className].baseExpected += baseExpected;
    byClass[student.className].carry += adjustments.carry || 0;
    byClass[student.className].extras += adjustments.extras || 0;
    byClass[student.className].expected += expected;
    byClass[student.className].paid += paid;
    byClass[student.className].arrears += arrears;
    byClass[student.className].requiredJan += requiredJan;
    byClass[student.className].paidJan += paidJan;
    byClass[student.className].requiredFeb += requiredFeb;
    byClass[student.className].paidFeb += paidFeb;
  });

  container.innerHTML = `
    <h3>Fees Arrears Summary</h3>
    <div>Year: ${year} • ${term}</div>
    <div class="meta">Rule: 50% by ${janCutoff}, balance by ${febCutoff}</div>
    <table class="report-table">
      <thead>
        <tr>
          <th>Class</th>
          <th>Base (KES)</th>
          <th>Carry (KES)</th>
          <th>Extras (KES)</th>
          <th>Total Expected (KES)</th>
          <th>Paid (KES)</th>
          <th>Arrears (KES)</th>
          <th>Paid by Jan (KES)</th>
          <th>Short Jan (KES)</th>
          <th>Paid by Feb (KES)</th>
          <th>Short Feb (KES)</th>
        </tr>
      </thead>
      <tbody>
        ${Object.keys(byClass)
          .map(
            (cls) => `
          <tr>
            <td>${cls}</td>
            <td>${byClass[cls].baseExpected.toLocaleString()}</td>
            <td>${byClass[cls].carry.toLocaleString()}</td>
            <td>${byClass[cls].extras.toLocaleString()}</td>
            <td>${byClass[cls].expected.toLocaleString()}</td>
            <td>${byClass[cls].paid.toLocaleString()}</td>
            <td>${byClass[cls].arrears.toLocaleString()}</td>
            <td>${byClass[cls].paidJan.toLocaleString()}</td>
            <td>${Math.max(byClass[cls].requiredJan - byClass[cls].paidJan, 0).toLocaleString()}</td>
            <td>${byClass[cls].paidFeb.toLocaleString()}</td>
            <td>${Math.max(byClass[cls].requiredFeb - byClass[cls].paidFeb, 0).toLocaleString()}</td>
          </tr>
        `
          )
          .join("")}
      </tbody>
      <tfoot>
        <tr>
          <th>Total</th>
          <th>${totalBase.toLocaleString()}</th>
          <th>${totalCarry.toLocaleString()}</th>
          <th>${totalExtras.toLocaleString()}</th>
          <th>${totalExpected.toLocaleString()}</th>
          <th>${totalPaid.toLocaleString()}</th>
          <th>${totalArrears.toLocaleString()}</th>
          <th>${totalPaidJan.toLocaleString()}</th>
          <th>${Math.max(totalRequiredJan - totalPaidJan, 0).toLocaleString()}</th>
          <th>${totalPaidFeb.toLocaleString()}</th>
          <th>${Math.max(totalRequiredFeb - totalPaidFeb, 0).toLocaleString()}</th>
        </tr>
      </tfoot>
    </table>
  `;
}

function renderTopDebtors() {
  const year = Number($("feesReportYear").value);
  const term = $("feesReportTerm").value;
  const limit = Number($("topDebtorsLimit").value || 20);
  const container = $("topDebtorsSummary");

  if (!year) {
    container.innerHTML = "<p>Please enter a year for the arrears list.</p>";
    return;
  }

  const rows = state.students
    .map((student) => {
      const storedExpected = getExpected(student.id, year, term);
      const classDefault = getClassDefault(year, term, student.className);
      const adjustments = getAdjustments(student.id, year, term);
      const baseExpected = storedExpected || classDefault || 0;
      const expected = baseExpected + (adjustments.carry || 0) + (adjustments.extras || 0);
      const paid = sumPayments(student.id, year, term);
      const arrears = Math.max(expected - paid, 0);
      return { student, expected, paid, arrears };
    })
    .filter((r) => r.arrears > 0)
    .sort((a, b) => b.arrears - a.arrears)
    .slice(0, limit);

  if (rows.length === 0) {
    container.innerHTML = "<p>No arrears found for this term.</p>";
    return;
  }

  container.innerHTML = `
    <h3>Student Arrears List</h3>
    <div>Year: ${year} • ${term}</div>
    <table class="report-table">
      <thead>
        <tr>
          <th>Student</th>
          <th>Class</th>
          <th>Expected (KES)</th>
          <th>Paid (KES)</th>
          <th>Arrears (KES)</th>
        </tr>
      </thead>
      <tbody>
        ${rows
          .map(
            ({ student, expected, paid, arrears }) => `
          <tr>
            <td><button class="linklike student-link" data-student-id="${student.id}">${student.name} (${student.adm})</button></td>
            <td>${student.className}</td>
            <td>${expected.toLocaleString()}</td>
            <td>${paid.toLocaleString()}</td>
            <td>${arrears.toLocaleString()}</td>
          </tr>
        `
          )
          .join("")}
      </tbody>
    </table>
  `;
}

function computeAttendanceSummary(studentId) {
  let present = 0;
  let absent = 0;
  let unmarked = 0;
  const student = state.students.find((s) => s.id === studentId);
  if (!student) return { present, absent, unmarked };

  Object.keys(state.attendance || {}).forEach((date) => {
    const entry = getAttendanceFor(date, student.className)[studentId];
    if (entry === "present") present += 1;
    else if (entry === "absent") absent += 1;
    else if (entry === undefined) unmarked += 1;
  });
  return { present, absent, unmarked };
}

function renderStudentProfile(studentId) {
  const student = state.students.find((s) => s.id === studentId);
  if (!student) return;

  const year = Number($("studentModalYear").value);
  const term = $("studentModalTerm").value;

  $("studentModalName").textContent = student.name;
  $("studentModalMeta").textContent = `Adm: ${student.adm} • ${student.className}`;
  const meta = $("studentPrintMeta");
  if (meta) {
    meta.textContent = `Student: ${student.name} (${student.adm}) • ${student.className} • ${year} ${term}`;
  }

  const attendance = computeAttendanceSummary(studentId);
  const totalMarked = attendance.present + attendance.absent;
  const rate = totalMarked === 0 ? 0 : Math.round((attendance.present / totalMarked) * 100);

  $("studentAttendanceSummary").innerHTML = `
    <h3>Attendance Summary</h3>
    <div>Present: ${attendance.present} • Absent: ${attendance.absent} • Unmarked: ${attendance.unmarked}</div>
    <div>Attendance Rate: ${rate}%</div>
  `;

  const storedExpected = getExpected(studentId, year, term);
  const classDefault = getClassDefault(year, term, student.className);
  const adjustments = getAdjustments(studentId, year, term);
  const baseExpected = storedExpected || classDefault || 0;
  const expected = baseExpected + (adjustments.carry || 0) + (adjustments.extras || 0);
  const paid = sumPayments(studentId, year, term);
  const arrears = Math.max(expected - paid, 0);

  const payments = state.fees.payments
    .filter((p) => p.studentId === studentId && p.year === year && p.term === term)
    .sort((a, b) => a.date.localeCompare(b.date));

  $("studentFeesSummary").innerHTML = `
    <h3>Fees Summary</h3>
    <div>Year: ${year} • ${term}</div>
    <div>Base Expected: KES ${baseExpected.toLocaleString()}</div>
    <div>Carry-Over: KES ${(adjustments.carry || 0).toLocaleString()}</div>
    <div>Extras: KES ${(adjustments.extras || 0).toLocaleString()}</div>
    <div>Total Expected: KES ${expected.toLocaleString()}</div>
    <div>Paid: KES ${paid.toLocaleString()}</div>
    <div>Arrears: KES ${arrears.toLocaleString()}</div>
    <table class="report-table">
      <thead>
        <tr>
          <th>Date</th>
          <th>Method</th>
          <th>Amount (KES)</th>
        </tr>
      </thead>
      <tbody>
        ${payments.length === 0 ? "<tr><td colspan=\"3\">No payments recorded.</td></tr>" : ""}
        ${payments
          .map(
            (p) => `
          <tr>
            <td>${p.date}</td>
            <td>${p.method}</td>
            <td>${Number(p.amount).toLocaleString()}</td>
          </tr>
        `
          )
          .join("")}
      </tbody>
    </table>
  `;
}

function openStudentModal(studentId) {
  const modal = $("studentModal");
  if (!modal) return;
  if (!cloudReady) return;
  const student = state.students.find((s) => s.id === studentId);
  if (!student) return;
  currentStudentId = studentId;
  const year = Number($("feesYear")?.value || new Date().getFullYear());
  $("studentModalYear").value = year;
  $("studentModalTerm").value = $("feesTerm")?.value || "Term 1";
  renderStudentProfile(studentId);
  modal.classList.remove("hidden");
}

function closeStudentModal() {
  const modal = $("studentModal");
  if (!modal) return;
  modal.classList.add("hidden");
  currentStudentId = null;
}

function addStudent(name, adm, className) {
  const exists = state.students.some((s) => s.adm.toLowerCase() === adm.toLowerCase());
  if (exists) {
    alert("Admission number already exists.");
    return;
  }
  const student = {
    id: crypto.randomUUID(),
    name: name.trim(),
    adm: adm.trim(),
    className,
  };
  state.students.push(student);
  saveStudents();
  const defaultFee = getClassDefault(new Date().getFullYear(), "Term 1", className);
  if (defaultFee > 0) {
    setExpected(student.id, new Date().getFullYear(), "Term 1", defaultFee);
  }
  renderStudents();
  renderAttendance();
}

function deleteStudent(id) {
  state.students = state.students.filter((s) => s.id !== id);
  saveStudents();
  renderStudents();
  renderAttendance();
}

function editStudent(id) {
  const student = state.students.find((s) => s.id === id);
  if (!student) return;
  const name = prompt("Student name:", student.name);
  if (!name) return;
  const adm = prompt("Admission number:", student.adm);
  if (!adm) return;
  const className = prompt("Class (e.g., Grade 3):", student.className);
  if (!className) return;
  student.name = name.trim();
  student.adm = adm.trim();
  student.className = className.trim();
  saveStudents();
  renderStudents();
  renderAttendance();
}

function exportCsv() {
  const rows = [["Date", "Class", "Admission", "Student", "Status"]];
  Object.keys(state.attendance)
    .sort()
    .forEach((date) => {
      const classes = state.attendance[date];
      Object.keys(classes).forEach((className) => {
        const entries = classes[className];
        Object.keys(entries).forEach((studentId) => {
          const student = state.students.find((s) => s.id === studentId);
          const status = entries[studentId];
          if (!student) return;
          rows.push([date, className, student.adm, student.name, status]);
        });
      });
    });

  const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "steps-hub-attendance.csv";
  link.click();
  URL.revokeObjectURL(url);
}

function resetAllData() {
  if (!confirm("This will delete all students and attendance. Continue?")) return;
  state.students = [];
  state.attendance = {};
  state.fees = { plans: {}, adjustments: {}, payments: [] };
  saveStudents();
  saveAttendance();
  saveFees();
  renderStudents();
  renderAttendance();
  renderFees();
  renderReport();
}

function exportAllData() {
  const payload = {
    students: state.students,
    attendance: state.attendance,
    fees: state.fees,
    exportedAt: new Date().toISOString(),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "school-register-backup.json";
  link.click();
  URL.revokeObjectURL(url);
}

function restoreFromSeed() {
  if (!SEED || !SEED.students) {
    alert("Seed data not found.");
    return;
  }
  if (!confirm("This will replace current data with the spreadsheet data. Continue?")) return;
  state.students = SEED.students || [];
  state.attendance = {};
  state.fees = SEED.fees || { plans: {}, adjustments: {}, payments: [] };
  saveStudents();
  saveAttendance();
  saveFees();
  renderStudents();
  renderAttendance();
  renderFees();
  renderReport();
  renderFeesArrearsSummary();
  renderTopDebtors();
}

function importAllData(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(reader.result);
      if (!data || !Array.isArray(data.students)) {
        alert("Invalid backup file.");
        return;
      }
      state.students = data.students || [];
      state.attendance = data.attendance || {};
      state.fees = data.fees || { plans: {}, adjustments: {}, payments: [] };
      saveStudents();
      saveAttendance();
      saveFees();
      renderStudents();
      renderAttendance();
      renderFees();
      renderReport();
      renderFeesArrearsSummary();
      renderTopDebtors();
    } catch (err) {
      alert("Could not import file.");
    }
  };
  reader.readAsText(file);
}

function wireEvents() {
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      tab.classList.add("active");
      $("tab-" + tab.dataset.tab).classList.add("active");
    });
  });

  document.querySelectorAll(".subtab").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll(".subtab").forEach((t) => t.classList.remove("active"));
      document.querySelectorAll(".subtab-panel").forEach((p) => p.classList.remove("active"));
      tab.classList.add("active");
      $("subtab-" + tab.dataset.subtab).classList.add("active");
      localStorage.setItem(STORAGE_KEYS.reportsSubtab, tab.dataset.subtab);
    });
  });

  $("attendanceClass").addEventListener("change", renderAttendance);
  $("attendanceDate").addEventListener("change", renderAttendance);
  $("fillTerm1Btn").addEventListener("click", () => {
    // Term 1 2026: 2026-01-06 to today
    fillMissingPresent("2026-01-06", todayISO(), true, true);
  });
  if ($("addHolidayBtn")) {
    $("addHolidayBtn").addEventListener("click", () => {
      const date = $("holidayDate").value;
      if (!date) return;
      if (!state.holidays.includes(date)) {
        state.holidays.push(date);
        saveHolidays();
        renderHolidays();
      }
    });
  }
  if ($("holidayList")) {
    $("holidayList").addEventListener("click", (event) => {
      const btn = event.target.closest("button");
      if (!btn) return;
      const date = btn.dataset.holiday;
      if (!date) return;
      state.holidays = state.holidays.filter((d) => d !== date);
      saveHolidays();
      renderHolidays();
    });
  }
  if ($("dashPeriod")) {
    $("dashPeriod").addEventListener("change", () => {
      $("dashTermRange").classList.toggle("hidden", $("dashPeriod").value !== "term");
      if ($("dashPeriod").value === "term") {
        const preset = TERM_DATES_2026[$("dashTermSelect").value];
        if (preset) {
          $("dashTermFrom").value = preset.start;
          $("dashTermTo").value = preset.end;
        }
      }
      renderDashboard();
    });
    $("dashDate").addEventListener("change", renderDashboard);
    $("dashClass").addEventListener("change", renderDashboard);
    $("dashTermFrom").addEventListener("change", renderDashboard);
    $("dashTermTo").addEventListener("change", renderDashboard);
    $("dashTermSelect").addEventListener("change", () => {
      const preset = TERM_DATES_2026[$("dashTermSelect").value];
      if (preset) {
        $("dashTermFrom").value = preset.start;
        $("dashTermTo").value = preset.end;
      }
      renderDashboard();
    });
    $("dashFeesYear").addEventListener("input", renderDashboard);
    $("dashFeesTerm").addEventListener("change", renderDashboard);
    $("dashGenerateBtn").addEventListener("click", renderDashboard);
  }

  if ($("reportTermSelect")) {
    $("reportTermSelect").addEventListener("change", () => {
      setReportTermDates();
      renderReport();
    });
  }

  $("attendanceList").addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    const studentId = button.dataset.id;
    const status = button.dataset.status;
    const date = $("attendanceDate").value;
    const className = $("attendanceClass").value;
    if (status === "clear") {
      setAttendanceFor(date, className, studentId, null);
    } else {
      setAttendanceFor(date, className, studentId, status);
    }
    renderAttendance();
  });

  $("markAllPresentBtn").addEventListener("click", () => {
    const date = $("attendanceDate").value;
    const className = $("attendanceClass").value;
    const students = state.students.filter((s) => s.className === className);
    students.forEach((student) => setAttendanceFor(date, className, student.id, "present"));
    renderAttendance();
  });

  $("studentForm").addEventListener("submit", (event) => {
    event.preventDefault();
    addStudent($("studentName").value, $("studentAdm").value, $("studentClass").value);
    event.target.reset();
  });

  $("studentsList").addEventListener("click", (event) => {
    const button = event.target.closest("button");
    if (!button) return;
    if (button.classList.contains("student-link")) {
      openStudentModal(button.dataset.studentId);
      return;
    }
    const action = button.dataset.action;
    const id = button.dataset.id;
    if (action === "delete") {
      if (confirm("Delete this student?")) {
        deleteStudent(id);
      }
    }
    if (action === "edit") {
      editStudent(id);
    }
  });

  $("filterClass").addEventListener("change", renderStudents);
  $("searchName").addEventListener("input", renderStudents);

  $("feesStudent").addEventListener("change", renderFees);
  $("feesYear").addEventListener("input", renderFees);
  $("feesTerm").addEventListener("change", renderFees);

  $("saveExpectedBtn").addEventListener("click", () => {
    const studentId = $("feesStudent").value;
    const year = Number($("feesYear").value);
    const term = $("feesTerm").value;
    const amount = Number($("feesExpected").value || 0);
    const carry = Number($("feesCarry").value || 0);
    const extras = Number($("feesExtras").value || 0);
    if (!studentId || !year) return;
    setExpected(studentId, year, term, amount);
    setAdjustments(studentId, year, term, carry, extras);
    renderFees();
  });

  $("addPaymentBtn").addEventListener("click", () => {
    const studentId = $("feesStudent").value;
    const year = Number($("feesYear").value);
    const term = $("feesTerm").value;
    const amount = Number($("paymentAmount").value || 0);
    const date = $("paymentDate").value;
    const method = $("paymentMethod").value;
    if (!studentId || !year || !date || amount <= 0) return;
    addPayment(studentId, year, term, amount, date, method);
    $("paymentAmount").value = "";
    renderFees();
  });

  $("printStatementBtn").addEventListener("click", () => {
    window.print();
  });

  $("generateReportBtn").addEventListener("click", renderReport);
  $("printReportBtn").addEventListener("click", () => {
    renderReport();
    withPrintMode("print-report", () => window.print());
  });
  if ($("printAllFeeStatementsBtn")) {
    $("printAllFeeStatementsBtn").addEventListener("click", () => {
      withPrintMode("print-student", () => {
        const year = Number($("feesReportYear").value || new Date().getFullYear());
        const term = $("feesReportTerm").value || "Term 1";
        const students = [...state.students].sort((a, b) => a.name.localeCompare(b.name));
        const container = $("studentFeesSummary");
        const header = $("studentPrintHeader");
        const meta = $("studentPrintMeta");
        if (!container || !header || !meta) return;
        const pages = students.map((s) => {
          const storedExpected = getExpected(s.id, year, term);
          const classDefault = getClassDefault(year, term, s.className);
          const adjustments = getAdjustments(s.id, year, term);
          const baseExpected = storedExpected || classDefault || 0;
          const expected = baseExpected + (adjustments.carry || 0) + (adjustments.extras || 0);
          const paid = sumPayments(s.id, year, term);
          const arrears = Math.max(expected - paid, 0);
          const payments = state.fees.payments
            .filter((p) => p.studentId === s.id && p.year === year && p.term === term)
            .sort((a, b) => a.date.localeCompare(b.date));
          return `
            <div class="print-page">
              <div class="print-brand">
                <img src="assets/logo.png" alt="Logo" />
                <div>
                  <div class="print-title">STEPS Hub</div>
                  <div class="print-subtitle">Student Fee Statement</div>
                  <div class="meta">Student: ${s.name} (${s.adm}) • ${s.className} • ${year} ${term}</div>
                </div>
              </div>
              <div class="report">
                <div>Base Expected: KES ${baseExpected.toLocaleString()}</div>
                <div>Carry-Over: KES ${(adjustments.carry || 0).toLocaleString()}</div>
                <div>Extras: KES ${(adjustments.extras || 0).toLocaleString()}</div>
                <div>Total Expected: KES ${expected.toLocaleString()}</div>
                <div>Paid: KES ${paid.toLocaleString()}</div>
                <div>Arrears: KES ${arrears.toLocaleString()}</div>
                <table class="report-table">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Method</th>
                      <th>Amount (KES)</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${payments.length === 0 ? "<tr><td colspan=\"3\">No payments recorded.</td></tr>" : ""}
                    ${payments
                      .map(
                        (p) => `
                      <tr>
                        <td>${p.date}</td>
                        <td>${p.method}</td>
                        <td>${Number(p.amount).toLocaleString()}</td>
                      </tr>
                    `
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>
            </div>
          `;
        });
        container.innerHTML = pages.join("");
        window.print();
        // Restore original single student view
        if (currentStudentId) renderStudentProfile(currentStudentId);
      });
    });
  }
  $("generateFeesReportBtn").addEventListener("click", renderFeesArrearsSummary);
  $("generateTopDebtorsBtn").addEventListener("click", renderTopDebtors);
  $("exportCsvBtn").addEventListener("click", exportCsv);
  $("resetDataBtn").addEventListener("click", resetAllData);

  $("exportDataBtn").addEventListener("click", exportAllData);
  $("importDataBtn").addEventListener("click", () => {
    $("importFileInput").click();
  });
  $("restoreSeedBtn").addEventListener("click", restoreFromSeed);
  $("importFileInput").addEventListener("change", (event) => {
    const file = event.target.files[0];
    if (file) importAllData(file);
    event.target.value = "";
  });

  if (APP_CONFIG.usePinAuth) {
    $("pinLoginBtn").addEventListener("click", handlePinLogin);
    $("pinLogoutBtn").addEventListener("click", handlePinLogout);
  } else if ($("authToggleBtn")) {
    // handled via setAuthButton
    $("signInBtn").addEventListener("click", handleSignIn);
    $("signUpBtn").addEventListener("click", handleSignUp);
    $("signOutBtn").addEventListener("click", handleSignOut);
    $("forceSignOutBtn").addEventListener("click", forceSignOut);
  }

  if ($("studentModalClose")) {
    $("studentModalClose").addEventListener("click", closeStudentModal);
  }
  if ($("studentModalRefresh")) {
    $("studentModalRefresh").addEventListener("click", () => {
      if (currentStudentId) renderStudentProfile(currentStudentId);
    });
  }
  if ($("studentModalYear")) {
    $("studentModalYear").addEventListener("input", () => {
      if (currentStudentId) renderStudentProfile(currentStudentId);
    });
  }
  if ($("studentModalTerm")) {
    $("studentModalTerm").addEventListener("change", () => {
      if (currentStudentId) renderStudentProfile(currentStudentId);
    });
  }
  if ($("studentModalPrint")) {
    $("studentModalPrint").addEventListener("click", () => {
      if (currentStudentId) renderStudentProfile(currentStudentId);
      withPrintMode("print-student", () => window.print());
    });
  }

  ["attendanceList", "reportSummary", "feesArrearsSummary", "topDebtorsSummary", "feesSummary"].forEach((id) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener("click", (event) => {
      const btn = event.target.closest(".student-link");
      if (!btn) return;
      openStudentModal(btn.dataset.studentId);
    });
  });

  const modal = $("studentModal");
  if (modal) {
    modal.addEventListener("click", (event) => {
      if (event.target === modal) closeStudentModal();
    });
  }
}

async function init() {
  loadState();
  setUpSelects();
  closeStudentModal();
  $("attendanceDate").value = todayISO();
  $("feesYear").value = new Date().getFullYear();
  $("feesReportYear").value = new Date().getFullYear();
  $("paymentDate").value = todayISO();
  $("reportFrom").value = todayISO();
  $("reportTo").value = todayISO();
  if ($("reportTermSelect")) {
    $("reportTermSelect").value = "term1";
    setReportTermDates();
  }
  if ($("dashDate")) {
    $("dashDate").value = todayISO();
    $("dashTermFrom").value = TERM_DATES_2026.term1.start;
    $("dashTermTo").value = TERM_DATES_2026.term1.end;
    $("dashTermRange").classList.add("hidden");
    $("dashFeesYear").value = new Date().getFullYear();
    $("dashFeesTerm").value = "Term 1";
  }
  renderStudents();
  renderAttendance();
  if ($("dashPeriod")) renderDashboard();
  renderFees();
  renderReport();
  renderFeesArrearsSummary();
  renderTopDebtors();
  wireEvents();

  const savedSubtab = localStorage.getItem(STORAGE_KEYS.reportsSubtab);
  if (savedSubtab) {
    const btn = document.querySelector(`.subtab[data-subtab="${savedSubtab}"]`);
    if (btn) btn.click();
  }

  if (APP_CONFIG.usePinAuth) {
    initPinAuth();
  } else {
    await initCloud();
  }

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }
  if (!APP_CONFIG.usePinAuth) {
    showLaunchOverlay(false);
  }
}

init();
