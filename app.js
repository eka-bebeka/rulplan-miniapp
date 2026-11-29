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
const slug = /^[a-z0-9][a-z0-9-]{2,47}$/.test(rawSlug) ? rawSlug : "";
let durationMinutes = 60;
let timezone = "Europe/Moscow";
let selected = new Set();
let currentSlots = [];
let submitted = false;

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
  elements.submit.disabled = submitted || size < 2;
  elements.submit.textContent = size < 2
    ? "Выберите минимум 2 окна"
    : `Отправить ${size} ${size < 5 ? "варианта" : "вариантов"}`;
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
  if (submitted) return;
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

async function loadAvailability() {
  clearError();
  elements.loading.hidden = false;
  elements.slots.replaceChildren();
  selected = new Set();
  updateSelectionUi();

  if (!slug) {
    elements.loading.hidden = true;
    showError("Не найдена ссылка инструктора. Откройте запись из его Telegram-бота.");
    return;
  }

  try {
    const range = dateRange();
    const query = new URLSearchParams({
      slug,
      from: range.from,
      to: range.to,
      durationMinutes: String(durationMinutes),
    });
    const response = await fetch(`${CONFIG.apiBase}/public-availability?${query}`, {
      headers: apiHeaders(),
    });
    const body = await responseBody(response);
    timezone = body.timezone || timezone;
    currentSlots = Array.isArray(body.slots) ? body.slots : [];
    elements.instructorName.textContent = `Запись к инструктору ${body.instructor.displayName}`;
    renderSlots();
  } catch (error) {
    currentSlots = [];
    showError(error instanceof Error ? error.message : "Не удалось загрузить расписание");
  } finally {
    elements.loading.hidden = true;
  }
}

elements.durationButtons.forEach((button) => {
  button.addEventListener("click", () => {
    const nextDuration = Number(button.dataset.duration);
    if (nextDuration === durationMinutes || submitted) return;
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

  if (selected.size < 2) {
    showError("Выберите минимум два подходящих окна.");
    return;
  }
  if (!elements.form.reportValidity()) return;
  if (!telegram?.initData) {
    elements.status.classList.add("is-error");
    elements.status.textContent = "Для отправки откройте страницу внутри Telegram.";
    return;
  }

  elements.submit.disabled = true;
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
    submitted = true;
    elements.status.classList.add("is-success");
    elements.status.textContent = "Заявка отправлена. Инструктор подтвердит подходящие окна одним сообщением.";
    elements.submit.textContent = "Заявка отправлена";
    elements.form.querySelectorAll("input, button").forEach((item) => { item.disabled = true; });
    document.querySelectorAll(".slot, .choice").forEach((item) => { item.disabled = true; });
    telegram?.HapticFeedback?.notificationOccurred("success");
  } catch (error) {
    elements.submit.disabled = false;
    elements.status.classList.add("is-error");
    elements.status.textContent = error instanceof Error ? error.message : "Не удалось отправить заявку";
    updateSelectionUi();
    telegram?.HapticFeedback?.notificationOccurred("error");
  }
});

updateSelectionUi();
loadAvailability();
