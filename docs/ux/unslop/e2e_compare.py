"""Which browser tests does a run break that `main` does not already break?

The e2e job is green even when tests fail (`continue-on-error` in ci.yml), so read its log, not its colour:
  gh api repos/digitalefficiency/restomatch/actions/jobs/<job id>/logs > /tmp/run.log
  python3 docs/ux/unslop/e2e_compare.py /tmp/run.log
A log of a local `playwright test --reporter=list` works too. `--list` prints the failed tests only, which is how
e2e-main-failures.txt was made (main 25424f0a, the run of 28.12.2026). e2e-main-failures-january.txt is the same commit
run here on a finished build in the first hours of January, when the current month is empty. A name that stands only
there is still printed as new, with a note: look why it fails before you call it older than your work.
"""
import os, re, sys

def failed(path):
    """The names under every "N failed" summary, without the line number, which moves when a file changes."""
    out, inside = {}, False
    for raw in open(path, encoding='utf-8', errors='replace'):
        line = re.sub(r'\x1b\[[0-9;]*[A-Za-z]', '', raw.rstrip('\n'))
        line = re.sub(r'^\d{4}-\d\d-\d\dT[\d:.]+Z ', '', line)            # the time that GitHub writes first
        if re.match(r'\s+\d+ (failed|flaky|skipped|did not run|passed|interrupted)\b', line):
            inside = ' failed' in line
        elif inside and (m := re.match(r'\s+\[[\w-]+\] › e2e/(\S+?):(\d+):\d+ › (.+?)[\s─]*$', line)):
            out[f'{m[1]} › {m[3]}'] = m[2]
        elif inside and line.strip():
            inside = False
    return out

if __name__ == '__main__':
    now = failed(sys.argv[1])
    if '--list' in sys.argv:
        print('\n'.join(sorted(now)))
        sys.exit()
    here = os.path.dirname(os.path.abspath(__file__))
    names = lambda file: set(open(os.path.join(here, file), encoding='utf-8').read().splitlines())
    before, january = names('e2e-main-failures.txt'), names('e2e-main-failures-january.txt')
    new = sorted(set(now) - before)
    print(f'{len(now)} failed, {len(now) - len(new)} of them fail on main too, {len(new)} new:')
    for name in new:
        print('  ', name, f'(line {now[name]})', '· on main too, on a finished build in January' if name in january else '')
