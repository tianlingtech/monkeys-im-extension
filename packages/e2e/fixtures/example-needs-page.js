const byId = (id) => document.getElementById(id);
const events = [];
const record = (event) => {
  events.push(event);
  byId("events").textContent = JSON.stringify(events);
};
localStorage.setItem("example-fixture-local", "synthetic-local-value");
sessionStorage.setItem("example-fixture-session", "synthetic-session-value");
for (const type of ["click", "dblclick", "mousedown", "mouseup"]) {
  byId("multi").addEventListener(type, (event) => record({
    type, detail: event.detail, trusted: event.isTrusted, buttons: event.buttons,
  }));
}
byId("replace").onclick = () => {
  setTimeout(() => {
    const button = document.createElement("button");
    button.textContent = "Ready action";
    button.onclick = () => record({ type: "semantic-click" });
    byId("semantic-slot").replaceChildren(button);
  }, 200);
};
byId("traffic").onclick = async () => {
  byId("network").textContent = "Request in flight";
  try {
    const response = await fetch("/api/slow?delay=700");
    await response.text();
    byId("network").textContent = "Request complete";
  } catch (error) {
    byId("network").textContent = `Request failed: ${String(error)}`;
  }
};
byId("schedule-traffic").onclick = () => {
  setTimeout(() => byId("traffic").click(), 150);
};
byId("binary").onclick = async () => {
  try {
    const response = await fetch("/api/binary");
    const body = await response.arrayBuffer();
    byId("network").textContent = `Binary bytes: ${body.byteLength}`;
  } catch (error) {
    byId("network").textContent = `Binary failed: ${String(error)}`;
  }
};
byId("binary-large").onclick = async () => {
  try {
    const response = await fetch("/api/binary-large");
    const body = await response.arrayBuffer();
    byId("network").textContent = `Large binary bytes: ${body.byteLength}`;
  } catch (error) {
    byId("network").textContent = `Large binary failed: ${String(error)}`;
  }
};
byId("popup").onclick = () => window.open("/popup", "_blank");
const theme = matchMedia("(prefers-color-scheme: dark)");
const showTheme = () => {
  byId("theme").textContent = theme.matches ? "dark" : "light";
};
theme.addEventListener("change", showTheme);
showTheme();
for (let index = 1; index <= 24; index += 1) {
  const row = document.createElement("div");
  row.className = "row";
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", `Row ${index}`);
  const label = document.createElement("span");
  label.textContent = `Marker ${index}`;
  const button = document.createElement("button");
  button.textContent = "Choose";
  button.onclick = () => { byId("selection").textContent = `Selected ${index}`; };
  row.append(label, button);
  byId("rows").append(row);
}
byId("outside").querySelector("button").onclick = () => {
  byId("selection").textContent = "Selected outside";
};
const source = byId("drag-source");
source.onpointerdown = (event) => {
  source.setPointerCapture(event.pointerId);
  record({ type: "drag-start", trusted: event.isTrusted, buttons: event.buttons });
};
source.onpointermove = (event) => {
  if (!source.hasPointerCapture(event.pointerId)) return;
  record({ type: "drag-move", trusted: event.isTrusted, buttons: event.buttons });
};
source.onpointerup = (event) => {
  const target = byId("drag-target").getBoundingClientRect();
  const hit = event.clientX >= target.left && event.clientX <= target.right
    && event.clientY >= target.top && event.clientY <= target.bottom;
  record({ type: "drag-end", hit, trusted: event.isTrusted,
    buttons: event.buttons });
  source.releasePointerCapture(event.pointerId);
};
window.exampleBootstrap.catch((error) => {
  console.error(`EXAMPLE_BOOTSTRAP_FAILED: ${String(error)}`);
});
console.log("EXAMPLE_INITIAL_EXTERNAL");
