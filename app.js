/* Ponto Digital - Fortem
 * - Registro por digital via WebAuthn (autenticador de plataforma do aparelho)
 * - Fallback por PIN local
 * - Armazenamento local (localStorage)
 * - Relatório mensal no modelo da folha de ponto
 */
(function () {
  "use strict";

  var STORAGE_KEY = "ponto_digital_v1";
  var CRED_KEY = "ponto_digital_cred_v1";

  var DEFAULT_CONFIG = {
    employeeName: "",
    employeeCpf: "",
    companyName: "FORTEM SOLUÇÕES EM TECNOLOGIA LTDA",
    cnpj: "CNPJ.: 58.956.230/0001-09 - Inscrição Estadual: 51043730010",
    address: "Rua Licínio Porto, 148 - Tirol - Belo Horizonte - Minas Gerais CEP - 30.662-420",
    pinHash: null,
    bioRegistered: false,
    credentialId: null
  };

  var PUNCH_TYPES = {
    entrada: { label: "Entrada", short: "Entrada" },
    saida_intervalo: { label: "Saída intervalo", short: "Saída int." },
    volta_intervalo: { label: "Volta intervalo", short: "Volta int." },
    saida: { label: "Saída", short: "Saída" }
  };
  var PUNCH_ORDER = ["entrada", "saida_intervalo", "volta_intervalo", "saida"];

  function loadState() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { config: clone(DEFAULT_CONFIG), punches: [] };
      var parsed = JSON.parse(raw);
      var cfg = Object.assign(clone(DEFAULT_CONFIG), parsed.config || {});
      if (!cfg.employeeName) cfg.employeeName = DEFAULT_CONFIG.employeeName;
      if (!cfg.employeeCpf) cfg.employeeCpf = DEFAULT_CONFIG.employeeCpf;
      return {
        config: cfg,
        punches: Array.isArray(parsed.punches) ? parsed.punches : []
      };
    } catch (e) {
      return { config: clone(DEFAULT_CONFIG), punches: [] };
    }
  }

  function saveState() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  }

  function clone(obj) { return JSON.parse(JSON.stringify(obj)); }

  var state = loadState();
  var pendingPunchType = null;

  /* ---------- Utilities ---------- */
  function pad(n) { return String(n).padStart(2, "0"); }

  function nowISODate(d) {
    d = d || new Date();
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }

  function nowTime(d) {
    d = d || new Date();
    return pad(d.getHours()) + ":" + pad(d.getMinutes());
  }

  function nowTimeFull(d) {
    d = d || new Date();
    return pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds());
  }

  function formatDateBR(iso) {
    var p = iso.split("-");
    return p[2] + "/" + p[1] + "/" + p[0];
  }

  function monthLabel(ym) {
    var p = ym.split("-");
    var months = ["Janeiro","Fevereiro","Março","Abril","Maio","Junho","Julho","Agosto","Setembro","Outubro","Novembro","Dezembro"];
    return months[parseInt(p[1], 10) - 1] + " / " + p[0];
  }

  function weekdayShort(date) {
    var days = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
    return days[date.getDay()];
  }

  function isWeekend(date) {
    var d = date.getDay();
    return d === 0 || d === 6;
  }

  function uid() {
    return Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 9);
  }

  function escapeHtml(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  function $(id) { return document.getElementById(id); }

  function toast(msg, kind) {
    var el = $("toast");
    el.textContent = msg;
    el.className = "toast show " + (kind || "");
    clearTimeout(toast._t);
    toast._t = setTimeout(function () { el.className = "toast"; }, 3200);
  }

  function bufToBase64(buf) {
    var bytes = new Uint8Array(buf);
    var s = "";
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return btoa(s);
  }
  function base64ToBuf(b64) {
    var s = atob(b64);
    var bytes = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
    return bytes.buffer;
  }
  function randomChallenge() {
    var a = new Uint8Array(32);
    crypto.getRandomValues(a);
    return a.buffer;
  }

  async function sha256(text) {
    var enc = new TextEncoder().encode(text);
    var buf = await crypto.subtle.digest("SHA-256", enc);
    return bufToBase64(buf);
  }
  /* ---------- Storage helpers ---------- */
  function getPunchesForDate(isoDate) {
    return state.punches.filter(function (p) { return p.date === isoDate; })
      .sort(function (a, b) { return a.timestamp.localeCompare(b.timestamp); });
  }

  function getPunchForDateType(isoDate, type) {
    var list = getPunchesForDate(isoDate).filter(function (p) { return p.type === type; });
    return list.length ? list[list.length - 1] : null;
  }

  function addPunch(type, method) {
    var d = new Date();
    var rec = {
      id: uid(),
      date: nowISODate(d),
      time: nowTime(d),
      timestamp: d.toISOString(),
      type: type,
      method: method || "digital",
      employee: state.config.employeeName || ""
    };
    // replace existing same type on same day (re-registro)
    state.punches = state.punches.filter(function (p) { return !(p.date === rec.date && p.type === rec.type); });
    state.punches.push(rec);
    saveState();
    return rec;
  }

  /* ---------- Biometric (WebAuthn) ---------- */
  function webAuthnAvailable() {
    return !!(window.PublicKeyCredential && navigator.credentials && window.isSecureContext);
  }

  async function platformAuthenticatorAvailable() {
    if (!window.PublicKeyCredential || !PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable) return false;
    try { return await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(); }
    catch (e) { return false; }
  }

  function getStoredCredentialId() {
    return state.config.credentialId || localStorage.getItem(CRED_KEY) || null;
  }

  function storeCredentialId(id) {
    state.config.credentialId = id;
    state.config.bioRegistered = true;
    localStorage.setItem(CRED_KEY, id);
    saveState();
  }

  async function registerBiometric() {
    if (!webAuthnAvailable()) {
      throw new Error("Este navegador não suporta autenticação por digital neste contexto. Use HTTPS ou localhost.");
    }
    var available = await platformAuthenticatorAvailable();
    if (!available) {
      throw new Error("Nenhum autenticador de digital/biometria disponível neste aparelho.");
    }
    var userId = new Uint8Array(16);
    crypto.getRandomValues(userId);
    var employee = state.config.employeeName || "Colaborador";

    var publicKey = {
      challenge: randomChallenge(),
      rp: { name: "Ponto Digital Fortem" },
      user: {
        id: userId,
        name: (employee.toLowerCase().replace(/\s+/g, ".").replace(/[^a-z0-9.]/g, "") || "colaborador") + "@ponto.local",
        displayName: employee
      },
      pubKeyCredParams: [
        { type: "public-key", alg: -7 },
        { type: "public-key", alg: -257 }
      ],
      authenticatorSelection: {
        authenticatorAttachment: "platform",
        userVerification: "required",
        residentKey: "preferred"
      },
      timeout: 60000,
      attestation: "none"
    };

    var cred = await navigator.credentials.create({ publicKey: publicKey });
    if (!cred) throw new Error("Cadastro de digital cancelado.");
    var id = bufToBase64(cred.rawId);
    storeCredentialId(id);
    return id;
  }

  async function verifyBiometric() {
    if (!webAuthnAvailable()) {
      throw new Error("Autenticação por digital indisponível neste contexto.");
    }
    var storedId = getStoredCredentialId();
    var publicKey = {
      challenge: randomChallenge(),
      timeout: 60000,
      userVerification: "required",
      rpId: window.location.hostname || undefined
    };
    // If we know the credential, restrict to it; otherwise allow any platform credential.
    if (storedId) {
      publicKey.allowCredentials = [{ type: "public-key", id: base64ToBuf(storedId), transports: ["internal"] }];
    } else {
      // No stored credential: try discoverable/platform auth anyway (may work on some devices)
      // but prefer PIN in this case.
    }
    var assertion = await navigator.credentials.get({ publicKey: publicKey });
    if (!assertion) throw new Error("Confirmação por digital cancelada.");
    return true;
  }
  /* ---------- PIN ---------- */
  async function setPin(pin) {
    if (!pin) { state.config.pinHash = null; saveState(); return; }
    if (!/^\d{4,8}$/.test(pin)) throw new Error("O PIN deve ter de 4 a 8 dígitos.");
    state.config.pinHash = await sha256("ponto:" + pin);
    saveState();
  }
  async function verifyPin(pin) {
    if (!state.config.pinHash) return false;
    var h = await sha256("ponto:" + pin);
    return h === state.config.pinHash;
  }
  function hasPin() { return !!state.config.pinHash; }

  /* ---------- Auth flow ---------- */
  function canUseBiometricNow() {
    return webAuthnAvailable() && !!getStoredCredentialId();
  }

  function openPinModal(type) {
    pendingPunchType = type;
    $("pinPrompt").textContent = "Digite seu PIN para confirmar: " + PUNCH_TYPES[type].label + ".";
    $("pinInput").value = "";
    showModal("pinModal", true);
    setTimeout(function () { $("pinInput").focus(); }, 100);
  }
  function closePinModal() { showModal("pinModal", false); pendingPunchType = null; $("pinInput").value = ""; }

  async function confirmPin() {
    var pin = $("pinInput").value.trim();
    if (!pin) { toast("Informe o PIN.", "err"); return; }
    var ok = await verifyPin(pin);
    if (!ok) { toast("PIN incorreto.", "err"); $("pinInput").focus(); return; }
    var type = pendingPunchType;
    closePinModal();
    if (type) commitPunch(type, "pin");
  }

  async function handlePunch(type) {
    if (!state.config.employeeName) {
      toast("Configure o nome do colaborador antes de registrar.", "err");
      openSettings();
      return;
    }
    setStatus("busy", "Aguardando confirmação...", "Confirme com a digital do aparelho para registrar: " + PUNCH_TYPES[type].label + ".");
    disablePunchButtons(true);

    // Prefer biometric if registered
    if (canUseBiometricNow()) {
      try {
        await verifyBiometric();
        commitPunch(type, "digital");
        return;
      } catch (e) {
        var msg = (e && e.message) ? e.message : "Falha na confirmação por digital.";
        // If user cancelled or biometric failed but PIN exists, offer PIN
        if (hasPin()) {
          setStatus("warn", "Digital não confirmada", msg + " Você pode confirmar com o PIN.");
          disablePunchButtons(false);
          openPinModal(type);
          return;
        }
        setStatus("err", "Não foi possível confirmar", msg);
        disablePunchButtons(false);
        return;
      }
    }

    // No biometric registered: try biometric anyway? Better use PIN or register.
    if (webAuthnAvailable() && getStoredCredentialId() === null && !hasPin()) {
      // No method configured
      disablePunchButtons(false);
      setStatus("warn", "Configure a confirmação", "Cadastre sua digital ou defina um PIN nas configurações para registrar o ponto.");
      toast("Cadastre a digital ou um PIN nas configurações.", "err");
      openSettings();
      return;
    }

    // PIN fallback
    if (hasPin()) {
      disablePunchButtons(false);
      setStatus("warn", "Confirme com PIN", "A digital não está configurada neste aparelho. Use o PIN.");
      openPinModal(type);
      return;
    }

    disablePunchButtons(false);
    setStatus("err", "Confirmação indisponível", "Cadastre a digital ou um PIN nas configurações.");
    openSettings();
  }

  function commitPunch(type, method) {
    var rec = addPunch(type, method);
    renderToday();
    disablePunchButtons(false);
    setStatus("ok", "Ponto registrado", PUNCH_TYPES[type].label + " registrada às " + rec.time + " (" + (method === "digital" ? "digital" : "PIN") + ")." );
    toast(PUNCH_TYPES[type].label + " registrada às " + rec.time + ".", "ok");
  }
  /* ---------- UI ---------- */
  function setStatus(kind, title, msg) {
    var icon = $("statusIcon");
    icon.className = "status-icon " + (kind || "");
    $("statusTitle").textContent = title;
    $("statusMsg").textContent = msg;
  }

  function disablePunchButtons(disabled) {
    var btns = document.querySelectorAll(".punch-btn");
    for (var i = 0; i < btns.length; i++) btns[i].disabled = disabled;
  }

  function updateClock() {
    var d = new Date();
    $("clockTime").textContent = nowTimeFull(d);
    var days = ["domingo","segunda-feira","terça-feira","quarta-feira","quinta-feira","sexta-feira","sábado"];
    var months = ["janeiro","fevereiro","março","abril","maio","junho","julho","agosto","setembro","outubro","novembro","dezembro"];
    $("clockDate").textContent = days[d.getDay()] + ", " + d.getDate() + " de " + months[d.getMonth()] + " de " + d.getFullYear();
  }

  function renderEmployee() {
    var name = state.config.employeeName;
    $("employeePillName").textContent = name ? name : "Colaborador não configurado";
  }

  function renderToday() {
    var today = nowISODate();
    var list = getPunchesForDate(today);
    var ul = $("todayList");
    ul.innerHTML = "";
    if (!list.length) {
      ul.innerHTML = '<li class="empty">Nenhum registro hoje.</li>';
    } else {
      list.forEach(function (p) {
        var li = document.createElement("li");
        var label = PUNCH_TYPES[p.type] ? PUNCH_TYPES[p.type].label : p.type;
        var meta = p.method === "digital" ? "Confirmado por digital" : "Confirmado por PIN";
        li.innerHTML =
          '<div class="pl-left">' +
            '<span class="pl-dot ' + escapeHtml(p.type) + '"></span>' +
            '<div><div class="pl-name">' + escapeHtml(label) + '</div>' +
            '<div class="pl-meta">' + escapeHtml(meta) + '</div></div>' +
          '</div>' +
          '<div class="pl-time">' + escapeHtml(p.time) + '</div>';
        ul.appendChild(li);
      });
    }
    $("todayCount").textContent = list.length + (list.length === 1 ? " marcação" : " marcações");

    // Update buttons
    PUNCH_ORDER.forEach(function (type) {
      var p = getPunchForDateType(today, type);
      var el = $("time-" + type);
      if (el) el.textContent = p ? p.time : "--:--";
      var btn = document.querySelector('.punch-btn[data-type="' + type + '"]');
      if (btn) {
        if (p) btn.classList.add("done"); else btn.classList.remove("done");
      }
    });
  }

  function refreshBioNote() {
    var note = $("bioNote");
    var badge = $("bioBadge");
    if (canUseBiometricNow()) {
      badge.textContent = "Digital ativa";
      note.textContent = "A confirmação será feita pela digital cadastrada neste aparelho.";
      note.className = "bio-note";
    } else if (hasPin()) {
      badge.textContent = "PIN";
      note.textContent = "Digital não cadastrada. Os registros serão confirmados por PIN.";
      note.className = "bio-note warn";
    } else if (webAuthnAvailable()) {
      badge.textContent = "Configurar";
      note.textContent = "Cadastre sua digital nas configurações para registrar o ponto com segurança.";
      note.className = "bio-note warn";
    } else {
      badge.textContent = "PIN";
      note.textContent = "Este navegador não expõe a digital. Defina um PIN nas configurações para confirmar os registros.";
      note.className = "bio-note warn";
    }
  }

  function syncSettingsUI() {
    $("cfgEmployee").value = state.config.employeeName || "";
    $("cfgCpf").value = state.config.employeeCpf || "";
    $("cfgCompany").value = state.config.companyName || "";
    $("cfgCnpj").value = state.config.cnpj || "";
    $("cfgAddress").value = state.config.address || "";
    $("cfgPin").value = "";
    var bioText = $("bioStatusText");
    if (getStoredCredentialId()) {
      bioText.textContent = "Digital cadastrada neste aparelho. Pronta para confirmar registros.";
    } else if (webAuthnAvailable()) {
      bioText.textContent = "Nenhuma digital cadastrada. Toque em \"Cadastrar digital\" para registrar.";
    } else {
      bioText.textContent = "Digital não disponível neste navegador/contexto. Use HTTPS e um aparelho com leitor biométrico.";
    }
  }

  function showModal(id, show) {
    var el = $(id);
    if (!el) return;
    if (show) { el.classList.add("show"); el.setAttribute("aria-hidden", "false"); }
    else { el.classList.remove("show"); el.setAttribute("aria-hidden", "true"); }
  }
  function openSettings() { syncSettingsUI(); showModal("settingsModal", true); }
  function closeSettings() { showModal("settingsModal", false); }
  /* ---------- Settings actions ---------- */
  async function saveSettings() {
    var name = $("cfgEmployee").value.trim();
    var cpf = $("cfgCpf").value.trim();
    var company = $("cfgCompany").value.trim();
    var companyCnpj = $("cfgCnpj").value.trim();
    var address = $("cfgAddress").value.trim();
    var pin = $("cfgPin").value.trim();

    state.config.employeeName = name;
    state.config.employeeCpf = cpf;
    state.config.companyName = company || DEFAULT_CONFIG.companyName;
    state.config.cnpj = companyCnpj || DEFAULT_CONFIG.cnpj;
    state.config.address = address || DEFAULT_CONFIG.address;

    try {
      if (pin) {
        await setPin(pin);
      }
    } catch (e) {
      toast(e.message || "Erro ao salvar PIN.", "err");
      return;
    }

    saveState();
    renderEmployee();
    renderToday();
    refreshBioNote();
    syncSettingsUI();
    closeSettings();
    toast("Configurações salvas.", "ok");
  }

  async function handleRegisterBio() {
    if (!state.config.employeeName) {
      // allow but warn
      var n = $("cfgEmployee").value.trim();
      if (!n) { toast("Preencha o nome do colaborador antes de cadastrar a digital.", "err"); return; }
      state.config.employeeName = n; saveState(); renderEmployee();
    }
    var btn = $("btnRegisterBio");
    btn.disabled = true;
    btn.textContent = "Aguardando...";
    try {
      await registerBiometric();
      syncSettingsUI();
      refreshBioNote();
      toast("Digital cadastrada com sucesso.", "ok");
    } catch (e) {
      toast((e && e.message) ? e.message : "Não foi possível cadastrar a digital.", "err");
    } finally {
      btn.disabled = false;
      btn.textContent = "Cadastrar digital";
    }
  }
  /* ---------- Report ---------- */
  function getMonthPunches(ym) {
    // ym = YYYY-MM
    return state.punches.filter(function (p) { return p.date && p.date.slice(0, 7) === ym; });
  }

  function buildReportHTML(ym) {
    var parts = ym.split("-");
    var year = parseInt(parts[0], 10);
    var month = parseInt(parts[1], 10); // 1-12
    var daysInMonth = new Date(year, month, 0).getDate();

    var punches = getMonthPunches(ym);
    var byDate = {};
    punches.forEach(function (p) {
      if (!byDate[p.date]) byDate[p.date] = {};
      byDate[p.date][p.type] = p; // last wins (already deduped on insert)
    });

    var company = state.config.companyName || DEFAULT_CONFIG.companyName;
    var cnpj = state.config.cnpj || DEFAULT_CONFIG.cnpj;
    var address = state.config.address || DEFAULT_CONFIG.address;
    var employee = state.config.employeeName || "________________________________________";
    var cpf = state.config.employeeCpf || "";

    var html = '';
    html += '<div class="rep-header">';
    html += '  <img src="logo.png" alt="Logo da empresa" class="rep-logo" />';
    html += '  <p class="rep-company">' + escapeHtml(company) + '</p>';
    html += '  <p class="rep-address">' + escapeHtml(address) + '</p>';
    html += '  <p class="rep-cnpj">' + escapeHtml(cnpj) + '</p>';
    html += '</div>';

    html += '<div class="rep-title-row">';
    html += '  <div class="rep-title">FOLHA DE PONTO MENSAL</div>';
    html += '  <div class="rep-competencia"><span class="label">Competência:</span> <span class="value">' + escapeHtml(monthLabel(ym)) + '</span></div>';
    html += '</div>';

    html += '<div class="rep-employee-row">';
    html += '  <span class="label">PRESTADOR DE SERVIÇOS:</span>';
    html += '  <span class="value">' + escapeHtml(employee) + '</span>';
    if (cpf) {
      html += '  <span class="label" style="margin-left:auto;">CPF:</span>';
      html += '  <span class="value">' + escapeHtml(cpf) + '</span>';
    }
    html += '</div>';

    html += '<table class="rep-table">';
    html += '<thead><tr>';
    html += '  <th class="col-dia">DATA</th>';
    html += '  <th class="col-time">HORA ENTRADA</th>';
    html += '  <th class="col-time">SAÍDA INTERVALO</th>';
    html += '  <th class="col-time">VOLTA INTERVALO</th>';
    html += '  <th class="col-time">HORA SAÍDA</th>';
    html += '  <th class="col-sig">ASSINATURA DO EMPREGADO</th>';
    html += '</tr></thead>';
    html += '<tbody>';

    for (var day = 1; day <= daysInMonth; day++) {
      var iso = ym + "-" + pad(day);
      var dt = new Date(year, month - 1, day);
      var wk = weekdayShort(dt);
      var weekend = isWeekend(dt);
      var rec = byDate[iso] || {};
      var entrada = rec.entrada ? rec.entrada.time : "";
      var saidaI = rec.saida_intervalo ? rec.saida_intervalo.time : "";
      var voltaI = rec.volta_intervalo ? rec.volta_intervalo.time : "";
      var saida = rec.saida ? rec.saida.time : "";
      var hasAny = entrada || saidaI || voltaI || saida;

      // Signature cell: show digital confirmation marker when there are punches
      var sig = "";
      if (hasAny) {
        var methods = [];
        PUNCH_ORDER.forEach(function (t) { if (rec[t]) methods.push(rec[t].method); });
        var allDigital = methods.length > 0 && methods.every(function (m) { return m === "digital"; });
        var anyDigital = methods.some(function (m) { return m === "digital"; });
        if (allDigital) sig = "Confirmado por digital";
        else if (anyDigital) sig = "Confirmado (digital/PIN)";
        else sig = "Confirmado por PIN";
      }

      html += '<tr class="' + (weekend ? 'weekend' : '') + '">';
      html += '  <td class="col-dia"><span class="day-num">' + pad(day) + '/' + pad(month) + '</span><span class="day-week">' + wk + '</span></td>';
      html += '  <td class="col-time">' + escapeHtml(entrada) + '</td>';
      html += '  <td class="col-time">' + escapeHtml(saidaI) + '</td>';
      html += '  <td class="col-time">' + escapeHtml(voltaI) + '</td>';
      html += '  <td class="col-time">' + escapeHtml(saida) + '</td>';
      html += '  <td class="col-sig">' + escapeHtml(sig) + '</td>';
      html += '</tr>';
    }

    html += '</tbody></table>';

    html += '<div class="rep-footer">';
    html += '  <div class="rep-signature"><div class="line">Assinatura do Prestador</div></div>';
    html += '  <div class="rep-signature"><div class="line">Assinatura do Responsável</div></div>';
    html += '</div>';
    html += '<div class="rep-generated">Gerado em ' + escapeHtml(formatDateBR(nowISODate())) + ' às ' + escapeHtml(nowTime()) + ' pelo sistema Ponto Digital.</div>';

    return html;
  }

  function openReport(ym) {
    if (!ym) ym = $("reportMonth").value;
    if (!ym) { toast("Selecione a competência.", "err"); return; }
    var html = buildReportHTML(ym);
    $("reportPaper").innerHTML = html;
    $("reportOverlaySub").textContent = monthLabel(ym) + " — " + (state.config.employeeName || "Colaborador");
    $("reportOverlay").classList.add("show");
    $("reportOverlay").setAttribute("aria-hidden", "false");
  }

  function closeReport() {
    $("reportOverlay").classList.remove("show");
    $("reportOverlay").setAttribute("aria-hidden", "true");
  }

  function printReport() {
    // Ensure report is rendered
    var ym = $("reportMonth").value;
    if (!ym) { toast("Selecione a competência.", "err"); return; }
    if (!$("reportOverlay").classList.contains("show")) {
      openReport(ym);
      // give browser a moment to render before printing
      setTimeout(function () { window.print(); }, 250);
    } else {
      window.print();
    }
  }
  /* ---------- Init / events ---------- */
  function bind() {
    // Punch buttons
    var btns = document.querySelectorAll(".punch-btn");
    for (var i = 0; i < btns.length; i++) {
      (function (btn) {
        btn.addEventListener("click", function () {
          var type = btn.getAttribute("data-type");
          if (type) handlePunch(type);
        });
      })(btns[i]);
    }

    // Settings
    $("btnSettings").addEventListener("click", openSettings);
    $("btnCloseSettings").addEventListener("click", closeSettings);
    $("settingsBackdrop").addEventListener("click", closeSettings);
    $("btnSaveSettings").addEventListener("click", saveSettings);
    $("btnRegisterBio").addEventListener("click", handleRegisterBio);

    // PIN modal
    $("btnClosePin").addEventListener("click", closePinModal);
    $("pinBackdrop").addEventListener("click", closePinModal);
    $("btnConfirmPin").addEventListener("click", confirmPin);
    $("pinInput").addEventListener("keydown", function (e) { if (e.key === "Enter") confirmPin(); });

    // Report
    $("btnPreviewReport").addEventListener("click", function () { openReport($("reportMonth").value); });
    $("btnPrintReport").addEventListener("click", printReport);
    $("btnCloseReport").addEventListener("click", closeReport);
    $("btnPrintFromOverlay").addEventListener("click", function () { window.print(); });

    // default month = current month
    var d = new Date();
    $("reportMonth").value = d.getFullYear() + "-" + pad(d.getMonth() + 1);

    // Close modals on escape
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape") { closeSettings(); closePinModal(); closeReport(); }
    });
  }

  function init() {
    bind();
    updateClock();
    setInterval(updateClock, 1000);
    renderEmployee();
    renderToday();
    refreshBioNote();

    // Initial status
    if (!state.config.employeeName) {
      setStatus("warn", "Configure o colaborador", "Abra as configurações e informe o nome do colaborador para começar.");
    } else if (canUseBiometricNow()) {
      setStatus("ok", "Pronto para registrar", "Use sua digital para confirmar o ponto.");
    } else if (hasPin()) {
      setStatus("warn", "Usando PIN", "A digital não está cadastrada. O registro será confirmado por PIN.");
    } else {
      setStatus("warn", "Configure a confirmação", "Cadastre sua digital ou defina um PIN nas configurações.");
    }

    // Register service worker if present (optional, for installability)
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("./sw.js").catch(function () { /* ignore */ });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();




