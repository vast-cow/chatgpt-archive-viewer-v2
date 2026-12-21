export function setupBranches(container: HTMLElement, clearAnchor: () => void) {
  const select = container.querySelector<HTMLSelectElement>("#branch-select");
  const messages = new Map([...container.querySelectorAll<HTMLElement>("[data-message]")]
    .map((element) => [element.dataset.message!, element]));
  const questions = [...container.querySelectorAll<HTMLElement>("[data-question]")];
  const toc = container.querySelector<HTMLElement>("#questions")!;
  const empty = container.querySelector<HTMLElement>("#empty-path")!;

  function path(endpoint: string) {
    const selected = new Set<string>();
    for (let id = endpoint; id && messages.has(id) && !selected.has(id); id = messages.get(id)!.dataset.parent!) {
      selected.add(id);
    }
    return selected;
  }

  function show(endpoint: string) {
    if (!select) return;
    select.value = endpoint;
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

  select?.addEventListener("change", () => {
    show(select.value);
    clearAnchor();
  });

  return {
    selected: () => select?.value,
    restore(endpoint: string) {
      if (select && [...select.options].some(({ value }) => value === endpoint)) show(endpoint);
    },
    reveal(anchor: string) {
      const target = document.getElementById(anchor);
      if (!target || (target !== container && !container.contains(target))) return;
      const message = target.closest<HTMLElement>("[data-message]");
      if (select && message?.hidden) {
        const id = message.dataset.message!;
        const endpoints = [...select.options].map(({ value }) => value);
        const endpoint = endpoints.find((value) => value === id) ?? endpoints.find((value) => path(value).has(id));
        if (endpoint !== undefined) show(endpoint);
      }
      for (let element: Element | null = target.parentElement; element && element !== container; element = element.parentElement) {
        if (element instanceof HTMLDetailsElement) element.open = true;
      }
      return target;
    },
  };
}
