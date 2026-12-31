{
  const all = (sel, root = document) => [...root.querySelectorAll(sel)];
  const press = (root, name, value) => all(`[data-${name}-to]`, root).forEach((b) => b.setAttribute('aria-pressed', String(b.dataset[name + 'To'] === value)));
  const set = (fig, name, value) => { fig.dataset[name] = value; press(fig, name, value); };

  // On a phone the phone's own picture is the readable one, so it comes first.
  if (matchMedia('(max-width:759px)').matches) all('figure[data-has=dp]').forEach((fig) => set(fig, 'dev', 'p'));

  const dialog = document.getElementById('big');
  const image = document.getElementById('bigi');
  const pan = dialog.querySelector('.pan');
  let pair = {};

  function show(side) {
    const { src, width, alt } = pair[side];
    image.src = src;
    image.alt = alt;
    // Fit the window when the text stays readable, otherwise keep the real size and let it scroll.
    const room = pan.clientWidth - 32;
    image.style.width = `${room >= width * 0.55 ? Math.min(width, room) : width}px`;
    dialog.dataset.side = side;
    press(dialog, 'side', side);
  }

  function open(button) {
    const shot = button.closest('.shot');
    const fig = button.closest('figure');
    pair = Object.fromEntries(all(`.shot[data-d=${shot.dataset.d}]`, fig).map((s) => {
      const i = s.querySelector('img');
      return [s.dataset.s, { src: i.getAttribute('src'), width: Number(i.getAttribute('width')), alt: i.alt }];
    }));
    document.getElementById('bigt').textContent = fig.querySelector('h3').textContent;
    dialog.showModal();
    show(shot.dataset.s);
    pan.scrollTo(0, 0);
  }

  document.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.id === 'close') return dialog.close();
    if ('big' in button.dataset) return open(button);
    const box = button.closest('figure') ?? button.closest('dialog');
    if (button.dataset.devTo) set(box, 'dev', button.dataset.devTo);
    if (button.dataset.sideTo) box === dialog ? show(button.dataset.sideTo) : set(box, 'side', button.dataset.sideTo);
  });
}
