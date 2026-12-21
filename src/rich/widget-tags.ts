export const controlTags = new Set([
  "button", "pressable", "checkbox", "radio", "radio-group", "slider", "segmented-control",
  "input", "textarea", "select", "option", "form", "popover", "popover-trigger", "popover-content",
]);
export const scriptTags = new Set(["script", "style", "img", "link"]);
export const bindingTags = new Set([...controlTags, ...scriptTags, "AppBlock"]);
