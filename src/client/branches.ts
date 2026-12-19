export function setupBranches() {
  const branchSelect = document.querySelector<HTMLSelectElement>("#branch-select");
  if (!branchSelect) return;
  const select = branchSelect;
  const messages = new Map([...document.querySelectorAll<HTMLElement>("[data-message]")]
    .map((element) => [element.dataset.message!, element]));
  const questions = [...document.querySelectorAll<HTMLElement>("[data-question]")];
  const toc = document.querySelector<HTMLElement>("#questions")!;
  const empty = document.querySelector<HTMLElement>("#empty-path")!;
  function path(endpoint: string) {
    const selected = new Set<string>();
    for (let id = endpoint; id && messages.has(id); id = messages.get(id)!.dataset.parent!) selected.add(id);
    return selected;
  }
  function show(endpoint: string) {
    const visible = path(endpoint);
    for (const [id, element] of messages) element.hidden = !visible.has(id);
    let hasQuestion = false;
    for (const element of questions) {
      element.hidden = !visible.has(element.dataset.question!);
      hasQuestion ||= !element.hidden;
    }
    toc.hidden = !hasQuestion;
    empty.hidden = visible.size > 0;
  }
  select.addEventListener("change", () => {
    show(select.value);
    if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  });
  function revealHash() {
    if (!location.hash) return;
    let anchor: string;
    try { anchor = decodeURIComponent(location.hash.slice(1)); }
    catch { return; }
    const target = document.getElementById(anchor);
    const message = target?.closest<HTMLElement>("[data-message]");
    if (!message) return;
    if (message.hidden) {
      const endpoints = [...select.options].map(({ value }) => value);
      const id = message.dataset.message!;
      const endpoint = endpoints.find((value) => value === id) ?? endpoints.find((value) => path(value).has(id));
      if (endpoint === undefined) return;
      select.value = endpoint;
      show(endpoint);
      target?.scrollIntoView();
    }
    if (target?.closest(".references") instanceof HTMLDetailsElement) {
      const details = target.closest<HTMLDetailsElement>(".references")!;
      details.open = true;
      target.scrollIntoView();
    }
  }
  window.addEventListener("hashchange", revealHash);
  revealHash();
}
