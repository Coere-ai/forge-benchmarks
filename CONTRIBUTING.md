# Reporting problems

These numbers are published so anyone can check them. If something does
not add up, please open an issue.

- **A number that does not recompute.** Run `npm ci && npm test`, then paste
  the failing assertion and your Node.js version.
- **A difference in method.** If you think a system was called differently
  from its maker's own evaluation or documentation (a setting, a prompt, a
  default), point to the line in `src/` and the source you compare it with.
  We will rerun when the difference could change a result, and list the
  correction here and on the site.
- **Your own run differs.** Open an issue with your `run.json` (it holds no
  keys), the output of `npm run recompute -- runs/<id>`, the date, and
  roughly where you ran from. Expect some run-to-run variation (our two
  Coere Forge 4.0 runs differ by 10 correct answers), and read "Limits of
  the comparison" in the README first, especially "Dates".
- **Your own product.** If you work on one of these systems and want a
  setting changed for a rerun (another plan, model or option), say which. We
  would rather run it the way you intend.

Never paste API keys, and remove any key-like text from logs before you
post them.

Pull requests that fix the runner are welcome. A change to the method
must say so in its title, and the rows in `results/` are never edited:
a new run goes in a new folder.
