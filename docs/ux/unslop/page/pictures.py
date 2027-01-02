"""Cut the before|after sheets of the packages into single pictures for the owner's private page.

Usage, from the repository root:  python3 docs/ux/unslop/page/pictures.py <folder>  and then  build.py <folder>
The sheets are read from the pushed branches (`git fetch` first), so a retaken picture needs no other step.
Needs Pillow and numpy. Writes only into <folder>.
"""
import io, json, os, subprocess, sys
from PIL import Image
import numpy as np
OUT = os.path.join(sys.argv[1], 'img', '')
os.makedirs(OUT, exist_ok=True)
BRANCH = {'01': 'claude/unslop-01-site', '02': 'claude/unslop-02-demo', '03': 'claude/unslop-03-mail-automations',
          '04': 'claude/unslop-04-leaks-report', '05': 'claude/unslop-05-orders',
          '06': 'claude/unslop-06-suppliers-catalog', '07': 'claude/unslop-07-shared-finish',
          '08': 'claude/unslop-08-receiving-ask', '09': 'claude/unslop-09-words',
          '10': 'claude/unslop-10-legal'}

def sheet(path):
    """`04/leaks-1440-he.jpg` is that file in the folder UNSLOP-04 on the branch of package 04; `img/…` is a sheet kept here."""
    no, name = path.split('/', 1)
    if no == 'img': return Image.open(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', path)).convert('RGB')
    where = f'origin/{BRANCH[no]}:apps/web/e2e/__screenshots__/UNSLOP-{no}/{name}'
    return Image.open(io.BytesIO(subprocess.run(['git', 'show', where], check=True, capture_output=True).stdout)).convert('RGB')

def trim(im):
    """Drop the grey the sheet adds above and below a picture, and the row with its label."""
    a = np.asarray(im).astype(int)
    med = np.median(a, axis=1)                                   # a label row is mostly grey, a picture row is not
    grey = ((med.max(-1) - med.min(-1)) <= 8) & (med.mean(-1) > 85) & (med.mean(-1) < 200)
    rows = np.flatnonzero(~grey)
    return im.crop((0, rows[0], im.width, rows[-1] + 1)) if len(rows) else im

def save(im, name, kind):
    w = {'d': 1440, 'p': 390, 'm': 600}[kind]
    if im.width > w: im = im.resize((w, round(im.height * w / im.width)), Image.LANCZOS)
    im.save(f'{OUT}{name}.webp', quality=82, method=6)
    return dict(w=im.width, h=im.height)

def pair(im, xs, name, kind, y=(0, None)):
    out = []
    for side, (x0, x1) in zip('ba', xs):
        c = trim(im.crop((x0, y[0], x1, y[1] or im.height)))
        out.append(save(c, f'{name}-{side}', kind))
    return out

W = {2024: [(0, 1000), (1024, 2024)], 804: [(0, 390), (414, 804)], 2896: [(0, 1440), (1456, 2896)], 796: [(0, 390), (406, 796)],
     1824: [(0, 900), (924, 1824)], 2904: [(0, 1440), (1464, 2904)], 1928: [(16, 956), (972, 1912)], 1400: [(16, 346), (362, 692)], 884: [(0, 430), (454, 884)]}
D2, P2 = [(16, 736), (752, 1472)], [(1488, 1788), (1804, 2104)]
shots = {}
def add(key, path, kind, xs=None, y=(0, None)):
    im = sheet(path)
    shots[f'{key}-{kind}'] = pair(im, xs or W[im.width], f'{key}-{kind}', kind, y)

for page in ('home', 'product', 'pricing', 'about'):
    add('site-' + page, f'01/before-after__{page}__1440__he.jpg', 'd'); add('site-' + page, f'01/before-after__{page}__390__he.jpg', 'p')
for key, f, y in (('index', '01-index', 1541), ('home', '02-home', 1543), ('invoices', '03-invoices', 1541)):
    add('demo-' + key, f'02/{f}.jpg', 'd', D2, (17, y))
    add('demo-' + key, f'02/{f}.jpg', 'p', P2, (17, y))
for w, kind in ((1440, 'd'), (390, 'p')): add('demo-approvals', f'img/01-demo-approvals-{w}-he.jpg', kind)   # a page of rules: in full size
add('auto', '03/automations-owner-he-390-before-after.png', 'p')
for key, d, p in (('leak', '04/leaks-1440-he.jpg', None), ('monthly', '04/monthly-1440-he.jpg', None), ('proof', '04/proof-1440-he.jpg', None),
                  ('orders', '05/list-1440-he.png', '05/list-390-he.png'), ('order', '05/order-changed-1440-he.png', '05/order-changed-390-he.png'),
                  ('handled', '05/order-handled-1440-he.png', '05/order-handled-390-he.png'),
                  ('drafts', '05/list-empty-drafts-1440-he.png', '05/list-empty-drafts-390-he.png'),
                  ('supplier', '06/supplier-decision-1440-he.png', '06/supplier-decision-390-he.png'),
                  ('no-order', '06/supplier-invoice-without-order-1440-he.png', '06/supplier-invoice-without-order-390-he.png'),
                  ('suppliers', None, '06/suppliers-list-390-he.png'), ('ledger', '06/ledger-1440-he.png', '06/ledger-390-he.png'),
                  ('catalog', '06/catalog-1440-he.png', '06/catalog-390-he.png'), ('contracts', '06/contracts-1440-he.png', '06/contracts-390-he.png'),
                  ('team', '06/team-1440-he.png', '06/team-390-he.png'),
                  ('chain', '07/chain-1440-he.jpg', '07/chain-390.jpg'), ('food', '07/recipes-1440-he.jpg', None),
                  ('error', '07/error-page-1440-he.jpg', '07/error-page-390.jpg'), ('signin', None, '07/sign-in-message-390.jpg'),
                  ('receipts', None, '08/receipts-390-he.png'),
                  ('offline', None, '08/today-offline-390-he.png'), ('ask', None, '08/ask-390-he.png'),
                  ('count', '09/inventory-closed-1440-he.png', '09/inventory-closed-390-he.png'),
                  ('claims', '09/recovery-1440-he.png', '09/recovery-390-he.png'), ('close', '09/close-1440-he.png', None),
                  ('alloc', '09/invoice-small-1440-he.png', '09/invoice-small-390-he.png'),
                  ('consolidated', '09/consolidated-1440-he.png', '09/consolidated-390-he.png'),
                  ('cookie', '10/before-after__home__1440__he.jpg', '10/before-after__home__390__he.jpg'),
                  ('privacy', '10/before-after__privacy__1440__he.jpg', '10/before-after__privacy__390__he.jpg'),
                  ('login', None, '10/before-after__login__390__he.jpg')):
    if d: add(key, d, 'd')
    if p: add(key, p, 'p')
add('leak', '04/leaks-390.jpg', 'p', [(0, 330), (708, 1038)])
add('today', '08/today-390-he.png', 'p', y=(538, None))                    # the change is in the lower part of the screen
# mails: a sheet for before and a sheet for after, 612 px a column
for key, col, row in (('mail-gap', 0, 0), ('mail-daily', 2, 0)):
    res = []
    for side, f in (('b', 'before'), ('a', 'after')):
        im = sheet(f'03/mails-he-600-{f}.png')
        a = np.asarray(im).astype(int); x0 = col * 612
        strip = a[:, x0 + 5]; g = (abs(strip - 120).max(-1) <= 6); end = np.flatnonzero(g)[0]
        res.append(save(im.crop((x0, 0, x0 + 600, int(end))), f'{key}-m-{side}', 'm'))
    shots[f'{key}-m'] = res
json.dump(shots, open(os.path.join(sys.argv[1], 'shots.json'), 'w'), indent=0)
print(len(shots), 'pairs')
