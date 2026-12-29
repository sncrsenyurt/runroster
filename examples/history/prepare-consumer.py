"""Extract the pinned checkout and exact Bash steps from the history example."""
import os
import re
from pathlib import Path

template = Path(__file__).with_name("playwright-history.yml").read_text()
checkout = re.search(
    r"(?m)^      - name: Check out RunRoster$\n"
    r"        uses: actions/checkout@v6\n"
    r"        with:\n"
    r"          repository: sncrsenyurt/runroster\n"
    r"          ref: '([a-f0-9]{40})'\n"
    r"          path: tools/runroster\n"
    r"          sparse-checkout: \|\n"
    r"            src\n"
    r"            examples/history\n"
    r"          persist-credentials: false$",
    template,
)
if not checkout or not re.search(r"(?m)^on:\n  push:\n    branches: \[main\]$", template):
    raise SystemExit("History checkout or trusted trigger changed; update consumer smoke.")

steps = [
    ("Generate plan and run tests", "generate", r"        id: playwright\n        shell: bash\n"),
    ("Record history and enforce both results", "record",
     r"        shell: bash\n        env:\n"
     r"          RUNROSTER_DATABASE_URL: \$\{\{ secrets.RUNROSTER_DATABASE_URL \}\}\n"
     r"          RUNROSTER_COMMIT_SHA: \$\{\{ github.sha \}\}\n"
     r"          PLAYWRIGHT_STATUS: \$\{\{ steps.playwright.outputs.status \}\}\n"),
]
for title, name, header in steps:
    match = re.search(
        rf"(?m)^      - name: {title}$\n{header}        run: \|\n((?:          [^\n]+\n)+)",
        template,
    )
    if not match:
        raise SystemExit(f"History {name} step changed; update consumer smoke.")
    script = "".join(line[10:] for line in match[1].splitlines(keepends=True))
    (Path(os.environ["RUNNER_TEMP"]) / f"runroster-history-{name}.sh").write_text(script)

# The database credential is scoped to the recording step only.
if template.count("secrets.RUNROSTER_DATABASE_URL") != 1:
    raise SystemExit("Unexpected database secret reference.")
with open(os.environ["GITHUB_OUTPUT"], "a") as output:
    print(f"ref={checkout[1]}", file=output)
