---
name: tdd
description: Use for strict test-driven development in this repo whenever implementing a feature, bugfix, policy change, audit change, CLI behavior, or when the user asks for TDD. Requires red-green-refactor with observed failing tests before production code.
---

# TDD

For each behavior:

1. Add or update a focused test that expresses the desired API or behavior.
2. Run the focused test and confirm it fails for the expected missing behavior.
3. Implement the smallest code change that passes the test.
4. Rerun the focused test.
5. Refactor only while tests remain green.

After the behavior tests pass, run the broader package suite and then:

```bash
npm run ci:local
```

Never claim TDD coverage for code whose test was not observed failing first.
