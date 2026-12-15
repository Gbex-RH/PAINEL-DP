// Admin do Painel DP. Entra com o login Firebase do administrador e grava os
// cards direto no Firestore (coleção "cards"), com a lista de perfis que
// podem ver cada um (DP / Gestor / Colaborador). Não usa mais senha única
// nem commit no GitHub: o que for salvo vale na hora.
//
// As edições NÃO são gravadas uma a uma: o formulário só "aplica" a
// mudança num rascunho local (state.draft). O botão "Salvar tudo" envia
// todas as alterações pendentes de uma vez.
(function () {
  "use strict";

  const PERFIS = { dp: "DP", gestor: "Gestor", colaborador: "Colaborador" };

  const state = {
    server: [], // lista como está no Firestore
    draft: [], // lista com as alterações aplicadas e ainda não salvas
    pending: new Map(), // id -> "new" | "edited" | "deleted"
    editingId: null, // null = criando uma ferramenta nova
    saving: false,
  };

  let auth = null;
  let db = null;

  function $(id) {
    return document.getElementById(id);
  }

  function slugify(str) {
    return (str || "")
      .normalize("NFD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  }

  const clone = (v) => JSON.parse(JSON.stringify(v));

  function errorText(err) {
    if (err && err.code === "permission-denied") {
      return "Sem permissão no Firestore. Confirme se as regras novas foram publicadas no Firebase.";
    }
    if (err && err.code === "unavailable") return "Sem conexão com o Firebase. Tente de novo.";
    return (err && err.message) || "Erro inesperado.";
  }

  async function loadFromServer() {
    const snap = await db.collection("cards").get();
    const tools = snap.docs.map((d) => ({ ...d.data(), id: d.id }));
    state.server = tools;
    state.draft = clone(tools);
    state.pending.clear();
  }

  /* ---------- gate (login) ---------- */

  function showGate(msg) {
    $("admin-app").hidden = true;
    $("gate-screen").hidden = false;
    if (msg) {
      $("gate-error").textContent = msg;
      $("gate-error").hidden = false;
    }
  }

  async function enterAdmin() {
    try {
      await loadFromServer();
    } catch (err) {
      showGate(errorText(err));
      return;
    }
    $("gate-screen").hidden = true;
    $("admin-app").hidden = false;
    $("gate-error").hidden = true;
    resetForm();
  }

  async function handleGateSubmit(e) {
    e.preventDefault();
    $("gate-error").hidden = true;
    const btn = $("gate-submit");
    btn.disabled = true;
    try {
      await auth.signInWithEmailAndPassword($("gate-email").value.trim(), $("gate-password").value);
    } catch (err) {
      $("gate-error").textContent = "E-mail ou senha incorretos.";
      $("gate-error").hidden = false;
    } finally {
      btn.disabled = false;
    }
  }

  function onAuth(user) {
    if (!user) return showGate();
    if (String(user.email || "").toLowerCase() !== PAINEL_ADMIN_EMAIL) {
      auth.signOut();
      return showGate("Esta conta não é de administrador.");
    }
    enterAdmin();
  }

  /* ---------- barra de alterações pendentes ---------- */

  function renderPendingBar() {
    const n = state.pending.size;
    $("pending-bar").hidden = n === 0;
    $("pending-count").textContent =
      n === 1 ? "1 alteração não salva" : `${n} alterações não salvas`;
    $("btn-save-all").disabled = state.saving || n === 0;
    $("btn-save-all").textContent = state.saving ? "Salvando..." : "Salvar tudo";
    $("btn-discard-all").disabled = state.saving;
  }

  function showSaveError(message) {
    $("pending-error").textContent = message;
    $("pending-error-box").hidden = false;
  }

  function hideSaveError() {
    $("pending-error-box").hidden = true;
  }

  function buildChanges() {
    const changes = [];
    state.pending.forEach((kind, id) => {
      if (kind === "deleted") {
        changes.push({ op: "delete", id });
      } else {
        const tool = state.draft.find((t) => t.id === id);
        if (tool) changes.push({ op: "set", id, tool });
      }
    });
    return changes;
  }

  async function saveAll() {
    if (state.pending.size === 0 || state.saving) return;
    hideSaveError();
    state.saving = true;
    renderPendingBar();
    try {
      const changes = buildChanges();
      for (let i = 0; i < changes.length; i += 400) {
        const batch = db.batch();
        changes.slice(i, i + 400).forEach((ch) => {
          const ref = db.collection("cards").doc(ch.id);
          if (ch.op === "delete") batch.delete(ref);
          else batch.set(ref, ch.tool);
        });
        await batch.commit();
      }
      const keep = state.editingId;
      await loadFromServer();
      const editing = keep && state.draft.find((t) => t.id === keep);
      if (editing) loadToolIntoForm(editing);
      else resetForm();
      showFormMsg("success", "Tudo salvo! As mudanças já valem no painel.");
    } catch (err) {
      showSaveError(errorText(err));
    } finally {
      state.saving = false;
      renderPendingBar();
    }
  }

  function discardAll() {
    if (!confirm("Descartar todas as alterações não salvas?")) return;
    state.draft = clone(state.server);
    state.pending.clear();
    hideSaveError();
    resetForm();
  }

  /* ---------- importar os cards que hoje estão no arquivo público ---------- */

  function importCurrent() {
    if (typeof TOOLS === "undefined") return showFormMsg("error", "Não foi possível ler os cards atuais.");
    let added = 0;
    TOOLS.forEach((t) => {
      if (state.draft.some((d) => d.id === t.id)) return;
      const card = clone(t);
      card.perfis = ["dp"]; // começa só para o DP; o admin libera para os outros depois
      state.draft.push(card);
      state.pending.set(card.id, "new");
      added += 1;
    });
    resetForm();
    showFormMsg(
      added ? "success" : "error",
      added
        ? `${added} card(s) importado(s) só para o perfil DP. Clique em "Salvar tudo" para gravar.`
        : "Todos os cards atuais já estão na lista."
    );
  }

  /* ---------- lista de ferramentas ---------- */

  const PENDING_LABEL = { new: "novo", edited: "editado", deleted: "excluído" };

  function perfisText(tool) {
    const p = (tool.perfis || []).map((x) => PERFIS[x]).filter(Boolean);
    return p.length ? p.join(", ") : "ninguém";
  }

  function renderToolsList() {
    const container = $("tools-list");
    const sorted = [...state.draft].sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0));

    container.innerHTML = "";
    if (sorted.length === 0) {
      const p = document.createElement("p");
      p.className = "muted";
      p.textContent = "Nenhum card ainda. Use \"Importar cards atuais\" ou crie um novo.";
      container.appendChild(p);
    }
    sorted.forEach((tool) => {
      const kind = state.pending.get(tool.id);
      const row = document.createElement("div");
      row.className =
        "tool-row" +
        (tool.id === state.editingId ? " active" : "") +
        (kind ? " pending pending--" + kind : "");
      row.innerHTML =
        '<div class="tool-row-info">' +
        '<div class="tool-row-name"></div>' +
        '<div class="tool-row-meta"></div>' +
        "</div>" +
        '<div class="tool-row-actions">' +
        (kind === "deleted"
          ? '<button type="button" class="btn-undo">Desfazer</button>'
          : '<button type="button" class="btn-edit">Editar</button>' +
            '<button type="button" class="btn-remove">Excluir</button>') +
        "</div>";

      row.querySelector(".tool-row-name").textContent = tool.name;
      if (kind) {
        const tag = document.createElement("span");
        tag.className = "pending-tag";
        tag.textContent = PENDING_LABEL[kind];
        row.querySelector(".tool-row-name").appendChild(tag);
      }
      row.querySelector(".tool-row-meta").textContent =
        tool.category + " · " + (tool.status === "hosted" ? "Acesso direto" : "Uso local") + " · Vê: " + perfisText(tool);

      if (kind === "deleted") {
        row.querySelector(".btn-undo").addEventListener("click", () => undoDelete(tool));
      } else {
        row.querySelector(".btn-edit").addEventListener("click", () => loadToolIntoForm(tool));
        row.querySelector(".btn-remove").addEventListener("click", () => deleteTool(tool));
      }

      container.appendChild(row);
    });

    renderCategoryOptions();
    renderPendingBar();
  }

  function renderCategoryOptions() {
    const list = $("category-options");
    const categories = [...new Set(state.draft.map((t) => t.category))];
    list.innerHTML = "";
    categories.forEach((c) => {
      const opt = document.createElement("option");
      opt.value = c;
      list.appendChild(opt);
    });
  }

  /* ---------- formulário ---------- */

  function showFormMsg(type, text) {
    $("form-error").hidden = true;
    $("form-success").hidden = true;
    const el = $(type === "error" ? "form-error" : "form-success");
    el.textContent = text;
    el.hidden = false;
  }

  function updateIconPreview() {
    const use = $("icon-preview-use");
    if (use) use.setAttribute("href", "#icon-" + $("f-icon").value);
  }

  function toggleStatusFields() {
    const status = $("f-status").value;
    $("fieldset-hosted").hidden = status !== "hosted";
    $("fieldset-local").hidden = status !== "local";
  }

  function setPerfisChecked(list) {
    document.querySelectorAll("[data-perfil]").forEach((cb) => {
      cb.checked = list.includes(cb.getAttribute("data-perfil"));
    });
  }

  function getPerfisChecked() {
    return [...document.querySelectorAll("[data-perfil]")]
      .filter((cb) => cb.checked)
      .map((cb) => cb.getAttribute("data-perfil"));
  }

  function resetForm() {
    state.editingId = null;
    $("form-title").textContent = "Nova ferramenta";
    $("tool-form").reset();
    $("f-id").value = "(gerado a partir do nome)";
    $("f-status").value = "hosted";
    $("f-icon").value = "layout-dashboard";
    updateIconPreview();
    $("f-card-size").value = "medium";
    setPerfisChecked(["dp"]);
    const maxOrder = state.draft.reduce((max, t) => Math.max(max, Number(t.order) || 0), 0);
    $("f-order").value = maxOrder + 10;
    $("btn-delete-tool").hidden = true;
    $("form-error").hidden = true;
    $("form-success").hidden = true;
    toggleStatusFields();
    renderToolsList();
  }

  function loadToolIntoForm(tool) {
    state.editingId = tool.id;
    $("form-title").textContent = "Editar: " + tool.name;
    $("form-error").hidden = true;
    $("form-success").hidden = true;

    $("f-name").value = tool.name;
    $("f-id").value = tool.id;
    $("f-category").value = tool.category;
    $("f-icon").value = tool.icon;
    updateIconPreview();
    $("f-description").value = tool.description;
    $("f-tags").value = (tool.tags || []).join(", ");
    $("f-highlight").value = tool.highlight || "";
    $("f-version").value = tool.version || "";
    $("f-card-size").value = tool.cardSize || "medium";
    $("f-order").value = tool.order;
    $("f-status").value = tool.status;
    setPerfisChecked(tool.perfis || []);

    $("f-hosted-url").value = tool.hosted ? tool.hosted.url || "" : "";
    $("f-hosted-authnote").value = tool.hosted ? tool.hosted.authNote || "" : "";

    $("f-local-reason").value = tool.local ? tool.local.reason || "" : "";
    $("f-local-steps").value = tool.local ? (tool.local.steps || []).join("\n") : "";
    $("f-local-path").value = tool.local ? tool.local.path || "" : "";
    $("f-local-command").value = tool.local ? tool.local.command || "" : "";
    $("f-local-besteffort").value = tool.local ? tool.local.bestEffortUrl || "" : "";

    $("btn-delete-tool").hidden = false;
    toggleStatusFields();
    renderToolsList();
  }

  function collectFormTool() {
    const status = $("f-status").value;
    return {
      name: $("f-name").value.trim(),
      category: $("f-category").value.trim(),
      icon: $("f-icon").value,
      description: $("f-description").value.trim(),
      tags: $("f-tags").value.split(",").map((t) => t.trim()).filter(Boolean),
      highlight: $("f-highlight").value.trim() || null,
      version: $("f-version").value.trim() || null,
      cardSize: $("f-card-size").value,
      order: Number($("f-order").value) || 999,
      perfis: getPerfisChecked(),
      status,
      hosted:
        status === "hosted"
          ? { url: $("f-hosted-url").value.trim(), authNote: $("f-hosted-authnote").value.trim() || null }
          : null,
      local:
        status === "local"
          ? {
              reason: $("f-local-reason").value.trim(),
              steps: $("f-local-steps").value.split("\n").map((s) => s.trim()).filter(Boolean),
              path: $("f-local-path").value.trim(),
              command: $("f-local-command").value.trim() || null,
              bestEffortUrl: $("f-local-besteffort").value.trim() || null,
            }
          : null,
    };
  }

  function validateLocally(tool) {
    const errors = [];
    const isHttp = (u) => {
      try {
        const p = new URL(u).protocol;
        return p === "http:" || p === "https:";
      } catch {
        return false;
      }
    };
    if (!tool.name || !tool.description || !tool.category) errors.push("Nome, descrição e categoria são obrigatórios.");
    if (/[<>]/.test(JSON.stringify(tool))) errors.push("Os campos não podem conter < ou >.");
    if (tool.perfis.length === 0) errors.push("Marque pelo menos um perfil que pode ver o card.");
    if (tool.status === "hosted" && !isHttp(tool.hosted.url)) {
      errors.push("A URL deve começar com http(s)://.");
    }
    if (tool.status === "local") {
      if (!tool.local.reason) errors.push("Motivo de uso local é obrigatório.");
      if (tool.local.steps.length === 0) errors.push("Informe pelo menos um passo.");
      if (!tool.local.path) errors.push("Caminho é obrigatório.");
      if (tool.local.bestEffortUrl && !isHttp(tool.local.bestEffortUrl)) {
        errors.push("O endereço 'se já estiver rodando' deve começar com http(s)://.");
      }
    }
    return errors;
  }

  function handleFormSubmit(e) {
    e.preventDefault();
    const tool = collectFormTool();
    const errors = validateLocally(tool);
    if (errors.length) return showFormMsg("error", errors.join(" "));

    if (state.editingId) {
      const idx = state.draft.findIndex((t) => t.id === state.editingId);
      tool.id = state.editingId;
      state.draft[idx] = tool;
      if (state.pending.get(tool.id) !== "new") state.pending.set(tool.id, "edited");
      loadToolIntoForm(tool);
    } else {
      tool.id = slugify(tool.name);
      if (!tool.id) return showFormMsg("error", "Não foi possível gerar um id a partir do nome.");
      if (state.draft.some((t) => t.id === tool.id)) {
        return showFormMsg("error", `Já existe uma ferramenta com o id "${tool.id}".`);
      }
      state.draft.push(tool);
      state.pending.set(tool.id, "new");
      loadToolIntoForm(tool);
    }
    showFormMsg("success", "Alteração aplicada. Clique em \"Salvar tudo\" (no topo) para publicar.");
  }

  function deleteTool(tool) {
    if (state.pending.get(tool.id) === "new") {
      state.draft = state.draft.filter((t) => t.id !== tool.id);
      state.pending.delete(tool.id);
    } else {
      state.pending.set(tool.id, "deleted");
    }
    if (state.editingId === tool.id) resetForm();
    else renderToolsList();
  }

  function undoDelete(tool) {
    const original = state.server.find((t) => t.id === tool.id);
    const idx = state.draft.findIndex((t) => t.id === tool.id);
    const changed = original && JSON.stringify(original) !== JSON.stringify(state.draft[idx]);
    if (changed) state.pending.set(tool.id, "edited");
    else state.pending.delete(tool.id);
    renderToolsList();
  }

  function init() {
    if (typeof firebase === "undefined" || typeof PAINEL_FIREBASE_CONFIG === "undefined") {
      showGate("Não foi possível carregar o Firebase. Verifique a internet.");
      return;
    }
    firebase.initializeApp(PAINEL_FIREBASE_CONFIG);
    auth = firebase.auth();
    db = firebase.firestore();

    $("gate-form").addEventListener("submit", handleGateSubmit);
    $("btn-logout").addEventListener("click", () => auth.signOut());
    $("btn-new-tool").addEventListener("click", resetForm);
    $("btn-import").addEventListener("click", importCurrent);
    $("tool-form").addEventListener("submit", handleFormSubmit);
    $("btn-delete-tool").addEventListener("click", () => {
      const tool = state.draft.find((t) => t.id === state.editingId);
      if (tool) deleteTool(tool);
    });
    $("f-status").addEventListener("change", toggleStatusFields);
    $("f-icon").addEventListener("change", updateIconPreview);
    $("btn-save-all").addEventListener("click", saveAll);
    $("btn-discard-all").addEventListener("click", discardAll);
    window.addEventListener("beforeunload", (e) => {
      if (state.pending.size > 0) {
        e.preventDefault();
        e.returnValue = "";
      }
    });
    auth.onAuthStateChanged(onAuth);
  }

  document.addEventListener("DOMContentLoaded", init);
})();
