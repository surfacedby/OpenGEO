const views = [
  ['Overview', 'workspace-preview.webp', 'Website overview after checking example.com', 'Preview the next Overview. Go from a missing description to the exact pages that need one.'],
  ['Pages', 'audit-preview.webp', 'The Pages screen showing checks for example.com', 'Inspect a page to see its headings, search settings and the changes worth reviewing.'],
  ['Connections', 'provider-preview.webp', 'AsCited connection settings', 'Connect the services you use once. They’re available across all your websites.'],
];
const controls = document.querySelector('#views');
const screen = document.querySelector('#screen');
const zoom = document.querySelector('#zoom');
const caption = document.querySelector('#caption');
let selection = 0;

async function show(index) {
  const request = ++selection;
  const [, file, description, copy] = views[index];
  const image = new Image();
  image.src = file;
  try {
    await image.decode();
  } catch {
    if (request === selection) caption.textContent = 'This preview couldn’t load. Select a view to try again.';
    return;
  }
  if (selection !== request) return;
  screen.src = zoom.href = file;
  screen.alt = description;
  caption.textContent = copy;
  Array.from(controls.children).forEach((button, i) => button.setAttribute('aria-pressed', String(index === i)));
}

views.forEach(([name], index) => {
  const button = document.createElement('button');
  button.textContent = name;
  button.setAttribute('aria-pressed', String(index === 0));
  button.addEventListener('click', () => show(index));
  controls.append(button);
});
controls.hidden = false;
