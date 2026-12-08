const ENVIRONMENTS = Object.freeze({
  gguwrfufvjkcbkjrjaqo: Object.freeze({
    environment: "development",
    publishableKey: "sb_publishable_oGGnHQBotwt_mLNZAyFGFQ_ogcsWJdb",
  }),
  zszirahxtmxzqjiqekma: Object.freeze({
    environment: "production",
    publishableKey: "sb_publishable_G1omz7ZQ2oiU53PsH35cSw_n0jYsvSX",
  }),
});

const HOST_PROJECTS = Object.freeze({
  "eka-bebeka.github.io": "zszirahxtmxzqjiqekma",
});

const hostname = window.location.hostname.toLowerCase();
const projectRef =
  HOST_PROJECTS[hostname] || hostname.match(/^([a-z]+)\.supabase\.co$/)?.[1] || "";
const selectedEnvironment = ENVIRONMENTS[projectRef];
if (!selectedEnvironment) {
  throw new Error("Mini App открыта с неподдерживаемого адреса.");
}

const CONFIG = Object.freeze({
  environment: selectedEnvironment.environment,
  projectRef,
  apiBase: `https://${projectRef}.supabase.co/functions/v1`,
  publishableKey: selectedEnvironment.publishableKey,
  policyVersion: "release-2026-11-29",
  horizonDays: 21,
});

const telegram = window.Telegram?.WebApp;
telegram?.ready();
telegram?.expand();

const elements = {
  instructorName: document.querySelector("#instructor-name"),
  instructorPicker: document.querySelector("#instructor-picker"),
  instructorOptions: document.querySelector("#instructor-options"),
  loading: document.querySelector("#loading"),
  error: document.querySelector("#error"),
  slots: document.querySelector("#slots"),
  count: document.querySelector("#selection-count"),
  durationButtons: [...document.querySelectorAll("[data-duration]")],
  form: document.querySelector("#booking-form"),
  name: document.querySelector("#client-name"),
  phone: document.querySelector("#client-phone"),
  consent: document.querySelector("#consent"),
  submit: document.querySelector("#submit-button"),
  status: document.querySelector("#form-status"),
};

const search = new URLSearchParams(window.location.search);
const rawSlug = search.get("slug") || telegram?.initDataUnsafe?.start_param || "";
const linkedSlug = /^[a-z0-9][a-z0-9-]{2,47}$/.test(rawSlug) ? rawSlug : "";
let slug = linkedSlug;
let durationMinutes = 60;
let timezone = "Europe/Moscow";
let selected = new Set();
let currentSlots = [];
let instructorOptions = [];
let availabilityRequestId = 0;
let availabilityController;
let isSubmitting = false;

const telegramUser = telegram?.initDataUnsafe?.user;
if (telegramUser) {
  elements.name.value = [telegramUser.first_name, telegramUser.last_name]
    .filter(Boolean)
    .join(" ");
}

function dateOnly(value) {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function dateRange() {
  const from = new Date();
  from.setHours(0, 0, 0, 0);
  const to = new Date(from);
  to.setDate(to.getDate() + CONFIG.horizonDays);
  return { from: dateOnly(from), to: dateOnly(to) };
}

function apiHeaders(extra = {}) {
  return { apikey: CONFIG.publishableKey, ...extra };
}

async function responseBody(response) {
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(body?.error?.message || "Не удалось выполнить запрос");
  }
  return body;
}

function showError(message) {
  elements.error.textContent = message;
  elements.error.hidden = false;
}

function clearError() {
  elements.error.textContent = "";
  elements.error.hidden = true;
}

function updateSelectionUi() {
  const size = selected.size;
  elements.count.textContent = `Выбрано: ${size}`;
  elements.submit.disabled = isSubmitting || size < 1;
  elements.submit.textContent = size < 1
    ? "Выберите время"
    : size === 1 ? "Отправить заявку" : `Отправить ${size} ${size < 5 ? "варианта" : "вариантов"}`;
}

function setSwitchControlsDisabled(disabled) {
  elements.durationButtons.forEach((button) => { button.disabled = disabled; });
  elements.instructorOptions
    ?.querySelectorAll("button")
    .forEach((button) => { button.disabled = disabled; });
}

function validSlug(value) {
  return typeof value === "string" && /^[a-z0-9][a-z0-9-]{2,47}$/.test(value);
}

function renderInstructorPicker() {
  elements.instructorPicker.hidden = instructorOptions.length === 0;
  elements.instructorOptions.replaceChildren();

  for (const instructor of instructorOptions) {
    const button = document.createElement("button");
    const active = instructor.slug === slug;
    button.type = "button";
    button.className = "choice";
    button.textContent = instructor.displayName;
    button.dataset.slug = instructor.slug;
    button.setAttribute("aria-pressed", String(active));
    if (active) button.classList.add("is-selected");
    button.addEventListener("click", () => selectInstructor(instructor.slug));
    elements.instructorOptions.append(button);
  }
  setSwitchControlsDisabled(isSubmitting);
}

function selectInstructor(nextSlug) {
  if (isSubmitting || !validSlug(nextSlug) || nextSlug === slug) return;
  slug = nextSlug;
  const instructor = instructorOptions.find((item) => item.slug === slug);
  if (instructor) {
    elements.instructorName.textContent = `Запись к инструктору ${instructor.displayName}`;
  }
  elements.status.className = "form-status";
  elements.status.textContent = "";
  renderInstructorPicker();
  loadAvailability();
}

function groupSlots(slots) {
  const groups = new Map();
  const dateKey = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  for (const slot of slots) {
    const key = dateKey.format(new Date(slot.startsAt));
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(slot);
  }
  return groups;
}

function renderSlots() {
  elements.slots.replaceChildren();
  if (!currentSlots.length) {
    const empty = document.createElement("div");
    empty.className = "state";
    empty.textContent = "На ближайшие три недели свободных окон пока нет.";
    elements.slots.append(empty);
    return;
  }

  const dayFormatter = new Intl.DateTimeFormat("ru-RU", {
    timeZone: timezone,
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const timeFormatter = new Intl.DateTimeFormat("ru-RU", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
  });

  for (const slots of groupSlots(currentSlots).values()) {
    const day = document.createElement("section");
    day.className = "day";
    const title = document.createElement("h3");
    title.className = "day-title";
    title.textContent = dayFormatter.format(new Date(slots[0].startsAt));
    const grid = document.createElement("div");
    grid.className = "slot-grid";

    for (const slot of slots) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "slot";
      button.textContent = timeFormatter.format(new Date(slot.startsAt));
      button.dataset.startsAt = slot.startsAt;
      button.setAttribute("aria-pressed", String(selected.has(slot.startsAt)));
      if (selected.has(slot.startsAt)) button.classList.add("is-selected");
      button.addEventListener("click", () => toggleSlot(button, slot.startsAt));
      grid.append(button);
    }

    day.append(title, grid);
    elements.slots.append(day);
  }
}

function toggleSlot(button, startsAt) {
  if (isSubmitting) return;
  if (selected.has(startsAt)) {
    selected.delete(startsAt);
    button.classList.remove("is-selected");
    button.setAttribute("aria-pressed", "false");
  } else {
    if (selected.size >= 12) {
      showError("В одной заявке можно выбрать не больше 12 окон.");
      return;
    }
    selected.add(startsAt);
    button.classList.add("is-selected");
    button.setAttribute("aria-pressed", "true");
    clearError();
  }
  updateSelectionUi();
  telegram?.HapticFeedback?.selectionChanged();
}

async function resolveInstructor() {
  if (!telegram?.initData) {
    return { slug: linkedSlug, instructors: [] };
  }
  const response = await fetch(`${CONFIG.apiBase}/public-availability`, {
    method: "POST",
    headers: apiHeaders({ "X-Telegram-Init-Data": telegram.initData }),
  });
  const body = await responseBody(response);
  const instructors = Array.isArray(body.instructors)
    ? body.instructors
      .filter((item) => validSlug(item?.slug) && typeof item?.displayName === "string")
      .map((item) => ({ slug: item.slug, displayName: item.displayName }))
    : [];
  return {
    slug: validSlug(body.slug) ? body.slug : "",
    instructors,
  };
}

async function loadAvailability() {
  const requestId = ++availabilityRequestId;
  availabilityController?.abort();
  const controller = new AbortController();
  availabilityController = controller;
  const requestedSlug = slug;
  const requestedDuration = durationMinutes;

  clearError();
  elements.loading.hidden = false;
  elements.slots.replaceChildren();
  selected = new Set();
  currentSlots = [];
  updateSelectionUi();

  if (!requestedSlug) {
    if (instructorOptions.length > 1) {
      elements.instructorName.textContent = "Выберите инструктора";
    } else {
      showError("Откройте персональную ссылку или QR-код инструктора один раз.");
    }
    elements.loading.hidden = true;
    return;
  }

  try {
    const range = dateRange();
    const query = new URLSearchParams({
      slug: requestedSlug,
      from: range.from,
      to: range.to,
      durationMinutes: String(requestedDuration),
    });
    const response = await fetch(`${CONFIG.apiBase}/public-availability?${query}`, {
      headers: apiHeaders(),
      signal: controller.signal,
    });
    const body = await responseBody(response);
    if (requestId !== availabilityRequestId) return;

    timezone = body.timezone || timezone;
    currentSlots = Array.isArray(body.slots) ? body.slots : [];
    const instructor = body.instructor?.displayName
      || instructorOptions.find((item) => item.slug === requestedSlug)?.displayName;
    elements.instructorName.textContent = instructor
      ? `Запись к инструктору ${instructor}`
      : "Запись к инструктору";
    renderSlots();
  } catch (error) {
    if (requestId !== availabilityRequestId || error?.name === "AbortError") return;
    currentSlots = [];
    showError(error instanceof Error ? error.message : "Не удалось загрузить расписание");
  } finally {
    if (requestId === availabilityRequestId) {
      elements.loading.hidden = true;
      availabilityController = undefined;
    }
  }
}

async function initialize() {
  elements.loading.hidden = false;
  try {
    const context = await resolveInstructor();
    instructorOptions = context.instructors;
    if (!linkedSlug && instructorOptions.length > 1) {
      slug = "";
    } else if (!slug) {
      slug = context.slug;
    }
    if (!slug && instructorOptions.length === 1) slug = instructorOptions[0].slug;
    renderInstructorPicker();
    if (!slug && instructorOptions.length > 1) {
      elements.instructorName.textContent = "Выберите инструктора";
      elements.loading.hidden = true;
      return;
    }
    await loadAvailability();
  } catch (error) {
    elements.loading.hidden = true;
    showError(error instanceof Error ? error.message : "Не удалось определить инструктора");
  }
}

elements.durationButtons.forEach((button) => {
  button.addEventListener("click", () => {
    const nextDuration = Number(button.dataset.duration);
    if (nextDuration === durationMinutes || isSubmitting) return;
    durationMinutes = nextDuration;
    for (const item of elements.durationButtons) {
      const active = item === button;
      item.classList.toggle("is-selected", active);
      item.setAttribute("aria-pressed", String(active));
    }
    loadAvailability();
  });
});

elements.form.addEventListener("submit", async (event) => {
  event.preventDefault();
  elements.status.className = "form-status";
  elements.status.textContent = "";

  if (selected.size < 1) {
    showError("Выберите подходящее время.");
    return;
  }
  if (!elements.form.reportValidity()) return;
  if (!telegram?.initData) {
    elements.status.classList.add("is-error");
    elements.status.textContent = "Для отправки откройте страницу внутри Telegram.";
    return;
  }

  isSubmitting = true;
  setSwitchControlsDisabled(true);
  updateSelectionUi();
  elements.submit.textContent = "Отправляю…";

  try {
    const response = await fetch(
      `${CONFIG.apiBase}/create-booking-request?slug=${encodeURIComponent(slug)}`,
      {
        method: "POST",
        headers: apiHeaders({
          "Content-Type": "application/json",
          "X-Telegram-Init-Data": telegram.initData,
        }),
        body: JSON.stringify({
          clientName: elements.name.value.trim(),
          clientPhone: elements.phone.value.trim(),
          durationMinutes,
          consent: {
            accepted: elements.consent.checked,
            policyVersion: CONFIG.policyVersion,
          },
          options: [...selected]
            .sort()
            .map((startsAt) => ({ startsAt })),
        }),
      },
    );
    await responseBody(response);
    isSubmitting = false;
    selected = new Set();
    renderSlots();
    setSwitchControlsDisabled(false);
    updateSelectionUi();
    elements.status.classList.add("is-success");
    elements.status.textContent = "Заявка отправлена. Можно выбрать другое время или инструктора и подать ещё одну заявку.";
    telegram?.HapticFeedback?.notificationOccurred("success");
  } catch (error) {
    isSubmitting = false;
    setSwitchControlsDisabled(false);
    elements.status.classList.add("is-error");
    elements.status.textContent = error instanceof Error ? error.message : "Не удалось отправить заявку";
    updateSelectionUi();
    telegram?.HapticFeedback?.notificationOccurred("error");
  }
});

updateSelectionUi();
initialize();
