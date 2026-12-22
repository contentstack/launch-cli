## Testing instructions

- Follow the Arrange, Act, Assert structure when writing unit tests.
- When writing unit tests, create individual unit tests that cover each logical branching in the code.
- For the happy path, can we have a single unit test where all the top level if conditions are executed? This might help with reducing the number of total unit tests created and still give same test coverage.
- For the tests for edge cases do not create separate describe blocks, keep the hierarchy flat.
- For the tests for edge cases, do not skip assertions, its still worth adding all assertions similar to the happy paths tests.
- Use only jest for writing test cases and refer existing unit test under the /src folder.
- Do not create code comments for any changes.

**What the tests must prove.** Every rule below exists because a defect shipped past a green suite
at 100% coverage on all four metrics. Coverage counts lines executed, not assertions made — treat
the gate as a floor, never as evidence of correctness.

1. **`=== undefined` is not "absent."** `null`, `false`, `0` and `''` are values. Any guard that
   means "was this supplied?" gets tested with all five. A `null` in `.cs-launch.json` once
   defeated the required-input check entirely, and `--org ''` once satisfied `required: true`
   and then had its `x-organization-uid` header dropped by a truthiness check in the transport.
   The rule the resolver now applies: a string that is empty or whitespace only is **absent**,
   wherever it came from, and a value that reaches the transport is one the transport will send.
2. **A fake that ignores its arguments proves nothing.** Fakes record what they were called with,
   and tests assert it. A `baseUrl()` fake that discarded its argument is why a wrong API base path
   reached a live 404 with every test green.
3. **Every computed number gets boundary tests.** Pagination arithmetic, HTTP status edges
   (204/299/300/304), retry counts. Two impossible ranges — `Showing 201-50 of 50` and
   `Showing 1-0 of 50` — shipped because only the middle of the range was ever exercised.
4. **Every rendered field gets a fallback and an absent-field test.** An API field you did not mark
   optional will still arrive missing. A project with no name crashed `projects:list` outright.
5. **Precedence tests assert the losers.** Proving the winner won cannot distinguish precedence
   from luck — assert that the prompt was *not* called when a flag supplied the value.
6. **Do not test the test.** A test that only exercises object spread, or that a fixture has the
   shape the same test just gave it, asserts nothing about the code under test.
7. **Every `await` on a command path gets a rejection test.** Errors thrown by `normalize`, by an
   api module, or by a token refresh must be proven to propagate with the right type and exit code.
8. **No coverage exclusions.** If a path is too awkward to test, that is a design signal. Fencing
   it out of `collectCoverageFrom` makes the 100% gate report a number about a subset of the
   source, which is worse than no gate.
9. **A green run must be a run that could have failed.** Before adding a case, name the one-line
   source change that turns it red; if you cannot, do not add it. A parametrised case whose body
   can only assert what the compiler already guarantees, an expectation computed by re-running the
   implementation's own expression, and a fake whose recorded arguments no assertion reads are all
   coverage without a verdict. Prove numeric and timing contracts by mutation: flip one comparison
   or delete one line and show the case that goes red. This rule exists because
   `src/deployments/deployment.watcher.ts` reported 100% on all four metrics under both coverage
   engines while its tests killed 1 of 6 targeted mutants - the error-path fake discarded the delay
   it was handed, and nothing read the documented `now() + delay >= deadline` boundary.

**A defect the live harness finds is closed only with two tests.** When the live harness
(`scripts/launch-cli-manual-tests` in the developer workspace, not this repository) finds a defect, it gets (1) a regression test that fails on the old
code and (2) a class-level test where one is feasible, before it is closed. The regression test pins
that bug; the class test fails on the *next* bug of the same kind, in code that does not exist yet.
Before writing a new class test, check the guards below: if the defect belongs to one of their
classes, extend that guard rather than adding a second one beside it. Each guard fails naming the
file and line that broke its rule, and each was proven red by reintroducing its defect.

| Guard | Rule it enforces | Found by |
|---|---|---|
| `test/guards/prompt-types.test.ts` | Every prompt call in `src` names a literal `type`, and every such type is registered with the real inquirer `terminalUx` prompts through once `LaunchCommand.init` has run. inquirer silently turns an unregistered type into a plain text box. | D1: `search-list` used, never registered |
| `test/integration/transport-content-type.test.ts` | For every method in `HTTP_METHODS`, a bodyless request carries no content type and a request with a body carries `application/json`, asserted on the wire. `withoutDefaultContentType` suppresses the utility client's default, so a bodyless POST, PUT or PATCH (for example `deployments:cancel`) no longer goes out as `application/x-www-form-urlencoded`. Only `utility-http-client.ts` builds an `HttpClient` and only `rest-client.ts` sets the JSON type. | D5: every DELETE sent `Content-Type: application/json` |
| `test/guards/tty-streams.test.ts` | `stdin.isTTY`, and the `isTTY` it becomes on the service context, are read only to decide whether the CLI may prompt (a read next to a prompt or a refusal to prompt) or on the plumbing lines that carry it there. Anything deciding what to draw reads `outputIsTTY` / `process.stdout.isTTY`. | D6: heartbeat drawn into a redirected file |
| `test/integration/deployments-request-bodies.test.ts` | A deployments mutation puts on the wire only the fields the management service DTO declares - `{commitHash?, uploadUid?}` for a create, `{deployment, reason?}` for a rollback - and never `environment`, which is the URL path. The service validates with `whitelist` and `forbidNonWhitelisted`, so any other key is a bare 400. | Live harness: `deployments:create` and `:rollback` sent `{environment, ...}` and failed with `Bad request` |
| `test/integration/retired-commands.test.ts` (named commands) | Every `launch:…` command named anywhere in `src` - a retirement message, a failure hint, an example - is either a registered command or on `PLANNED_COMMANDS` with the ticket that builds it, and a command drops off that list once it ships. | Review: retirement messages and hints pointed at commands the beta does not have |
| `test/guards/whole-number-flags.test.ts` | No source declares `Flags.integer`. A number flag is built with `wholeNumberFlag` in `src/core/catalog.ts`, whose parse throws a `FlagValueError` naming the flag and its range, so a bad value prints one sentence and exits 2 instead of oclif's `Parsing --limit` / `Expected an integer…` text. | Section 10.6: `--limit abc`, `--limit 0` and `--skip -1` printed raw oclif text |
| `test/guards/message-wording.test.ts` | No message in `src` names the API behind Launch (it says "Launch") or prints an HTTP status. A response the CLI cannot read is worded once, by `malformed` in `src/transport/envelope.ts`. Three further rules cover only the non-test `src` files CL-9513 touched, listed in `CL_9513_FILES` in the test: a message does not end a sentence with `!` (after any non-space character, before a quote, a `\n`, a `${...}` or a capital letter; a regex `(?!` is skipped), does not say "please" in any case, and does not wrap a path or any other token in single quotes (a message literal is tokenised so a quote inside a `${...}` does not count, a quote right after a letter or digit is an apostrophe, and a `%` token such as the `printf '%s'` shell example is skipped). A later ticket adds its own scoped list. `OUTSIDE_APPROVED_TEXT` exempts the one message this ticket does not own, matched by exact fragment: the `res.redirect` error in `src/functions/cloud-functions.ts` (two source lines, with "Please" and single-quoted example paths); the ticket that owns that wording removes the exemption. The single-quoted rule flags a path-like token (one with `/`, `.` or `~`) or a `${...}` interpolation, and ignores a literal that is only a quoted interpolation, so generated code and the shell-quoting helper need no exemption. | CL-9055: several messages exposed backend detail; CL-9513: message style |
| `test/guards/narrow-terminal.test.ts` | The real list and detail tables (`env:list`, `env:get`, `deployments:list`, `deployments:get`, `projects:list`, `projects:get`), drawn at 30 to 100 columns, print no line wider than the terminal, no ellipsis, and every UID whole on one line; a detail table also prints every field label whole and never as a `FIELD`/`VALUE` record. `renderTable` shrinks the widest column first, never below `minWidth` (`UID_WIDTH` for UID and detail-value columns) or ten characters, never shrinks a `label` column, and wraps cell text instead of cutting it. When the columns cannot fit, a detail table prints `<field>  <value>` lines and any other table prints each record as a stacked `LABEL  value` list; a value that would not fit beside its label goes on its own line indented two spaces. A UID is never wrapped, so 26 columns (two spaces and a UID) is the narrowest terminal the guarantee holds for. | Section 10.9: only the first column shrank, so `env:list` stayed 135 wide and `deployments:list` cut the deployment UID; PR #302 review: detail labels broke mid-word near 45 columns |
| `test/guards/prompt-funnel.test.ts` | Every prompt goes through `LaunchCommand`'s `ux`, built once as `cancelOnInterrupt(terminalUx)`, so Ctrl-C at any prompt exits 3. `terminalUx` (`src/core/terminal-ux.ts`) asks cli-utilities' own inquirer instance (`promptLibrary()`) directly, because `cliux.inquire` catches inquirer 12's `ExitPromptError` and calls `process.exit(130)` itself. In raw mode Ctrl-C reaches inquirer as typed input, not as a process `SIGINT`: an `@inquirer/core` prompt (input, list, checkbox, confirm) rejects with `ExitPromptError`, which the wrapper turns into `CancelledError`; the legacy `search-list` rejects with `AbortPromptError` and then raises a real `SIGINT`, so the wrapper cancels on the rejection at once and stays attached only to absorb that signal. The wrapper stays attached to `SIGINT` until the signal has reached every listener (it detaches in a microtask): inquirer's `cli-cursor` loads `signal-exit`, which re-raises `SIGINT` - exit 130 - when it finds itself the only listener, so a `once` listener made every list and checkbox prompt exit 130 (`src/core/interruptible-ux.test.ts` pins it). No source calls `cliux.inquire` / `prompt` / `confirm` under any name, hands `cliux` on as a value, imports a prompt library, uses `promptLibrary` outside `search-list.ts` and `terminal-ux.ts`, or uses `terminalUx` anywhere but that one funnel line; `search-list.ts` may register a type but never prompt. `test/integration/prompt-ctrl-c-on-a-terminal.test.ts` types a real Ctrl-C at each kind of prompt on a pseudo-terminal, because a simulated `SIGINT` is what let CL-8790 through. `test/support/pty/press-ctrl-c.py <marker> <command...>` (Python's stdlib `pty`, so `npm test` needs `python3`) runs the command on a pty, types Ctrl-C once `<marker>` is on screen and prints the exit code: negative for a signal death (-2 is SIGINT), 124 if `<marker>` never appeared, 125 if the command was still running 30 s later (it is killed). `ctrl-c-prompt.fixture.ts` calls `process.exit` with the error's exit code, as oclif's `Errors.handle` does for the CLI. | D2: Ctrl-C exited 130; CL-8790: it did again after cli-utilities 2 |

A new prompt, request, render path or command is covered by these guards without being listed in
them. Do not add an exemption to a guard to make a new file pass: if a guard is wrong about a file,
fix the rule and prove the fixed rule still goes red on the original defect.

**Dynamic imports under Jest — read before adding a `loadDataURL` test.** `loadDataURL` uses
`new Function('u', 'return import(u)')` so the dynamic import survives the commonjs build; a plain
`import()` is rewritten by `tsc` into `require()`, which cannot load a `data:` URL and silently
broke every cloud function in `dist`. The cost is that Jest's default VM cannot service that import,
so the suite runs under `--experimental-vm-modules`. A second test file triggering a sandboxed
dynamic import in the same process was re-tested and did **not** hang (27 of 27 passed). What it did
do in this repo was **cost 327 seconds of wall time, silently** - no failure, no warning, just a
suite that took minutes instead of seconds. Remember that a `jest.mock()` **without a factory still
loads the real module** to build its automock, so an automock of anything that reaches
`loadDataURL` pays that cost as surely as a real import does. Keep every `loadDataURL` case in
`src/functions/cloud-functions.test.ts`, and if bare `npm test` jumps well past a minute with every
test green, look here first.

**Integration tests.** `test/integration/` drives real code with only the network faked by `nock`.
`projects-list-command.test.ts` runs whole commands through `@oclif/test`'s `runCommand`, which
covers `init()`, the resolution chain, rendering and the `catch()` exit-code mapping in one pass.
Two things make that reliable and both are load-bearing. The config and the console redirect are
written once, in `test/support/oclif.ts`: build the config with `loadCliConfig()` and call
`routeConsoleLogToStdout()` in `beforeEach` rather than writing either out again.

- The `Config` is built from a root `Plugin` constructed with `ignoreManifest: true`. Without it, a
  generated `oclif.manifest.json` — `npm run prepack` writes one, and it is gitignored — makes oclif
  load the compiled `dist/commands` instead of `src`, so the suite would test stale compiled output
  and fail outright whenever `dist` is absent.
- `console.log` is redirected straight to `process.stdout` so jest's console decoration stays out of
  the captured stdout, and `process.exitCode` is reset after each run because oclif sets it while
  handling a simulated CLI failure and would otherwise fail the whole jest run. The reset stays in
  each file, in whichever hook that file needs it.

Jest runs with `restoreMocks: true`, so a `jest.spyOn` does not layer a spy on a spy for
the life of a file; `test/credential-guard.setup.ts` re-installs its guard each test.

`projects-command-flows.test.ts` drives the flows that only exist end to end: the
project-folder flow (no flags, `.cs-launch.json` supplying org and project), `--config` at
an arbitrary path, an OAUTH session asserted on the wire including 401 -> refresh -> 200,
and the interactive picker. Fake the network with `nock`, never `RestApiClient`.

**Driving a prompt.** Use `test/support/terminal.ts`, never a local copy. `pretendTerminal()` (or
`onTerminal(run)`) makes `process.stdin.isTTY` report true for the run and restores it, because jest's
stdin is not a terminal and `LaunchCommand` reads it to decide whether prompting is allowed;
`stdinReportingTTY(value)` sets any other value, `undefined` included. It sets the property through a
descriptor, not by assignment: once another suite in the same process has turned stdin into a real
stream, `process.stdin.isTTY = true` throws, and jest orders test files by their previous runtime, so
that shows up as an intermittent failure rather than a stable one. `answerPrompts({ message: answer })`
installs the `terminalUx.inquire` spy, records every prompt's message and payload in order, and throws on a
prompt it was not given an answer for; an answer of `CTRL_C` rejects the way a real Ctrl-C does: `ExitPromptError`, or for a
`search-list` prompt `AbortPromptError` followed by a `SIGINT`. `stubPrompts(handler)` installs the same spy with your own handler, and `test/no-terminal.setup.ts`
uses it to fail any test that reaches a prompt it did not stub. `projects-create.test.ts` uses the three together to drive all
eleven GitHub prompts through `launch:projects:create`, asserting their order, their offered defaults
and the submitted body, and to prove that a flag-supplied value is never asked for.

Every Launch interceptor in `projects-create.test.ts` goes through `hub()`, which requires
`x-organization-uid`: a request sent under the wrong organization then fails instead of being
absorbed. Scope a new command's interceptors the same way.

`projects-delete.test.ts` drives the confirm gate end to end - `launch:projects:delete` is the
first shipped command declaring `yes: {}`, so exit 3 and the no-TTY refusal are now reachable
through `runCommand`. Both refusal paths are proven **at the wire**: the test registers the lookup
and delete interceptors, asserts the lookup was consumed and the DELETE was not, and listens on
nock's `no match` emitter so an unexpected request is recorded rather than silently absorbed. A mock
call count would not have caught a request the command made through a different client.

## Layout

```
src/
  core/         the command framework: LaunchCommand, the resolver engine, errors,
                exit codes, the core flag catalog (coreFlags), region derivation, the
                .cs-launch.json store, and the output primitives
  transport/    RestApiClient, EventStreamClient (SSE, event-stream.ts), the one request-header
                builder both share, the retry policy, auth strategies, proxy detection,
                and LaunchApiError / LaunchNetworkError - no CLI wording lives here
  projects/     one resource: repository, value object, domain service, presenter,
                error wording, prompt adapter, and the flags it contributes
  environments/ the environment repository, DTOs, the framework preset table, the
                environment flags (including --env and its resolver and picker), the
                EnvironmentBuilder that turns them into a CreateEnvironmentInput, and the
                EnvironmentCreator / EnvironmentUpdater behind launch:env:create / :update.
                It reaches deployments, git and uploads, for create
  stacks/       the Contentstack stack and delivery-token lookups behind --from-stack, through the
                CmaSession (no Launch endpoint)
  variables/    the shared variable-source resolver (--var, --dotenv, --from-stack, a detected .env file), the
                writer behind launch:variables:set / :unset, and the presenter behind :list (variables and
                secrets in one table). Its VariablesApi owns the per-variable PATCH and the stack template
                read; the reads for unset and list go through environments and the shared api surface's
                secrets list.
                EnvironmentBuilder calls back into it for the create commands, so the two folders
                each name the other in the layering allow-list
  secrets/      SecretsApi (list and remove one secret) and the wording of the secret errors, reached through the
                api surface by variables:list and variables:unset. It has no commands of its own: launch:secrets:*
                was removed and answers as an unknown command, with no alias
  deployments/  the deployment repository, the status classification, the
                wait/stream loop and LogTail that projects:create, deployments:create
                and logs:get all drive, the DeploymentFollower that watches one
                deployment and announces its live URL, and the DeploymentCreator behind
                deployments:create. It reaches uploads, for a FileUpload create
  uploads/      zipping a folder, the signed upload URL, and the transfer behind every
                FileUpload source (FolderUploader). The UploadScope picks the endpoint:
                { org } for a new project, { org, project } for a new environment,
                { org, project, environment } for a deployment
  git/          the internal git-namespace / repository / branch lookups
  organizations/ the --org flag, its organization picker, and the lookup behind it,
                which reads the Contentstack Management API rather than Launch
  logs/         logs:get: the server-log window parser, the server-log repository and its cursor walk,
                the live log API over SSE, and the LiveLogFollower that reconnects it; the build-log
                follow is deployments'. It reaches deployments only
  cache/        the CDN cache purge behind launch:cache:purge: CacheApi, the --path / --tags / --hosts
                inputs and their normalisation, the criterion prompt and the success lines
  site/         the URL choice for an environment's live site (`siteUrlOf`, shared with the deployment follower),
                the opening and not-found lines, behind launch:site:open
  functions/    the cloud-function runtime and the serve flags, treated as a resource; edge/
                holds loadLaunchJson, which checks <data-dir>/launch.json with the deployment's rules,
                and edge-bundle.ts and edge-launcher.ts, which build and wrap the local edge function;
                edge-runtime.ts starts that function in workerd through Miniflare for --type edge,
                edge-router.ts holds the router worker and the outbound handler, and
                load-miniflare.ts is the one place Miniflare is imported
  resources.ts  the composition root: it assembles the catalog, the resolution table,
                the dependency map and the api surface out of the resources
  commands/     thin oclif commands - wire and call
```

`core` and `transport` never import a resource except through `resources.ts`, and they
never import each other's wording. A resource imports `core` and `transport` freely.
`test/guards/layering.test.ts` asserts this rather than leaving it to review: it reads every
source in `core/` and `transport/`, tests included, and fails on an import of a resource folder,
and it collects every cross-resource import in the non-test resource sources and fails on one the
allow-list does not name.
A command under `commands/launch/<resource>/` imports that resource and the resources its allow-list
names - `projects:create` takes the watch timing from `deployments` directly - so nothing needs
re-exporting through a resource just to be reachable from its command.
`core/inputs`, `core/launch-command`, `core/resolve` and `core/service-context` read values out of
`resources.ts`, so only the commands and the package entry `src/index.ts` may import them, or
`resources.ts` itself, at runtime - anything `resources.ts` loads importing one would close an import
loop. A type-only import of any of them is fine. The same test asserts that,
and that those four are exactly the `core` files reading `resources.ts`.
That is why `Pagination` lives in `src/core/render.ts` beside `renderPagination` and
`src/projects/types.ts` re-exports it, not the other way round.
`resources.ts` is the only file every resource touches; everything else about projects
lives under `src/projects/`.

`src/commands/` mirrors the oclif topic path and nothing else: `launch:projects:list`
is `src/commands/launch/projects/list.ts`, and that path is the public contract. One topic is
named differently from its resource folder: the environment commands are `launch:env:*`
(`src/commands/launch/env/`), owned by `src/environments/`, and `RESOURCE_OF_TOPIC` in
`test/guards/layering.test.ts` maps the one to the other. The V1 name `launch:environments` stays a
retired command pointing at `launch:env:list`. Topic
descriptions are declared in `package.json` under `oclif.topics`; without them oclif shows
a leaf command's description for the whole topic on every `csdx --help`.

## Adding a resource (V2)

A new resource - environments, variables, deployments, logs, cache - is a folder under
`src/` plus one line per contribution in `src/resources.ts`. Nothing else is shared.

1. **`src/<resource>/<resource>.api.ts`** - the repository. It takes a `RestApiClient`,
   returns typed data, and passes its own error wording to `client.request(req, MESSAGES)`.
   No `ux`, no prompts, no `process.exit` - a library module that calls `process.exit`
   takes the exit code out of the CLI's hands, which `CloudFunctions.serve` used to do.
   It re-exports its own `types.ts` so the DTOs have one import path.

   A repository that cannot finish what it was asked says so rather than returning a
   partial answer: paging past `MAX_PAGES` raises `ProjectScanLimitError`, because
   returning quietly made the resolver report "No project named X found in this
   organization" about a scan that never completed.

   Response types declare what can **arrive**, not what the service's DTO promises: `Project.uid`,
   `Project.name`, `Environment.uid`, `Deployment.uid` and `Pagination.count` are optional. Where a
   caller genuinely needs an id, the repository checks it with `hasUid` from
   `src/transport/envelope.ts` and raises a malformed-response error rather than hand back an entity
   nothing can address - `ProjectsApi.create`, `EnvironmentsApi.first` and `DeploymentsApi.latest`
   return `IdentifiedProject` / `IdentifiedEnvironment` / `IdentifiedDeployment`. A list consumer
   skips an entry with no uid. The envelope helpers take the bare noun phrase (`'project list'`) and
   choose both articles themselves.
2. **`src/<resource>/<resource>.errors.ts`** - a `Record<code, message>` of the
   `launch.<RESOURCE>.*` codes this resource rewords. The transport never knows a
   message; it parses a body into a status, a code and the API's own text, and the
   repository supplies the CLI wording.
3. **`src/<resource>/<resource>.presenter.ts`** - columns and detail fields. Presentation
   never lives in a command file: a test that wants the columns imports the presenter.
4. **`src/<resource>/<resource>.inputs.ts`** - the flags this resource introduces and
   their resolution specs; a resource that introduces none, as `git` does today, has no
   inputs file rather than an empty one. Transcribe a flag from the Commands Details page
   §"All flags" tables and never set `required: true`. Catalog flag definition objects
   are shared by reference across every command that uses them - never mutate one in
   place. A resolution spec is written `{ ... } satisfies ResolutionSpec<T, D>`, where
   `T` is the value type and `D` names the inputs it depends on, so `resolved.org` is a
   `string` inside a prompt or normalize callback rather than something to cast. A spec
   may carry `configPath` (a key of `ProjectConfig`, checked at compile time),
   `configLabel` (how the config-file notice names it; required alongside `configPath`,
   enforced by `src/resources.test.ts`), `dependsOn`, `prompt`, `normalize` and `default`.
5. **`src/resources.ts`** - spread the new flags into `catalog`, the new specs into
   `resolution`, the new dependencies into `DEPENDENCIES`, and add the repository to
   `ApiSurface` / `buildApi`. This is the one shared file, so expect to rebase on it.
6. **`src/commands/launch/<resource>/<verb>.ts`** - the command: a module-level
   `inputs({...})`, `static flags = flagsFor(...)`, and a `run()` that calls the api and
   renders through the presenter. Declare the spec at module level and extend
   `LaunchCommand<typeof theSpec>`; a class cannot reference its own static in its own
   `extends` clause.

Anything with domain behaviour - "is this a uid or a name?", "which uid does this name
have?" - is a value object and a domain service, not something inlined into a prompt module or a
resolution spec. The generic parts live once in `core`: `ResourceRef` (`core/resource-ref.ts`, a
24-hex value is a uid, anything else a name), `scanPages` (`core/paging.ts`, the page-at-a-time
walk with its stop rules and the `MAX_PAGES` ceiling) and `uidByName` (`core/name-lookup.ts`, an
exact, case-sensitive name match that skips entries without a uid). A resource contributes only its
wording and its page shape: `projects/project.resolver.ts` and `environments/environment.resolver.ts`
are the worked examples, and a new resource (variables, deployments) follows them rather than copying
the loop. The prompt module is a UI adapter that renders choices and nothing more.

**Typed resolved values.** `this.resolved.<flag>` carries the flag's own type, derived
from the catalog entry: `Flags.string` gives `string`, `Flags.integer` gives `number`,
`Flags.boolean` gives `boolean`. When the spec's `normalize` narrows the value, the narrower type is
what lands: a spec written `satisfies ResolutionSpec<string, never, FrameworkPreset>` makes
`this.resolved.framework` a `FrameworkPreset`, and `type`, `res-mode`, `auto-deploy` and `cs-auth`
arrive as `ProjectTypeChoice`, `ResponseMode` and `ToggleValue` the same way. It widens to
`| undefined` only when the input is
neither declared `required: true` nor given a `default` in its resolution spec. A command
should contain no casts at all; if one seems necessary, the type is wrong somewhere
above it.

A resolution entry declares what it needs resolved before it: the project spec carries
`dependsOn: PROJECT_DEPENDENCIES.project` (`['org']`) because its `prompt` and `normalize`
read `resolved.org`. `resolveInputs` resolves in dependency order, and between inputs with no dependency on each other,
in the order the `resolution` literal is written. That second rule is load-bearing in exactly one
place: `projectResolution` is spread before `organizationResolution`, so `projects:create` asks the
project type before the organization, as the pinned interactive order requires.
`test/integration/projects-create.test.ts` pins that order on the wire.
Declaring a dependency is the whole contract: a command that puts `project` in its
`inputs` without `org` is a **compile error** at the `inputs(...)` call (`Property 'org'
is missing`), and a spec that reaches `resolveInputs` cast past that check throws an
`InputDependencyError` naming both flags. A cycle between two entries throws the same
error naming the cycle rather than looping. `DEPENDENCIES` in `src/resources.ts` is the
single source: the runtime `dependsOn` and the compile-time constraint in
`src/core/inputs.ts` both read it. A key that is not a catalog flag is also a compile
error, so `inputs({ bogus: {} })` cannot ship.

Everything else - parsing, resolution, prompting, name-to-uid normalisation, retries,
auth headers, error mapping, exit codes, rendering - is inherited from `LaunchCommand`.
If a new resource needs a change in `src/core/` or `src/transport/`, that is a signal
worth raising rather than a routine edit.

**Confirm gate.** A destructive command opts in by adding `yes: {}` to its `inputs` - `--yes`
is deliberately not a global flag: it sits in `coreFlags` like `limit` (`org` lives in `src/organizations/`), and only
`LaunchCommand.baseFlags` (`--config`, `--data-dir`) reaches every command - and
`await this.confirm('<question>', '<requirement>')` in `run()` before the first request that changes anything. Reads
before it are expected: `projects:delete` fetches the project so the question can name it.
It returns silently when `--yes` was passed, prompts on a TTY with the question, exits 2 when there is neither,
and exits 3 when the user declines. Without a terminal the refusal states the requirement instead of asking the
question: `Deleting this environment needs confirmation. Pass --yes to confirm without an interactive terminal.`
Never assume a yes yourself.

**Retired V1 command names (FR27).** `launch` (bare), `launch:deployments`, `launch:environments`,
`launch:open`, `launch:logs`, `launch:rollback` and `launch:functions` still exist as commands, and
each one refuses with **exit 2** and the CLI's own message naming its V2 replacement. They exist as
commands rather than as nothing at all precisely so the message is ours: deleting the file would
give oclif's "command not found", which tells a V1 user nothing about where the command went.

`src/core/retired-command.ts` holds `RetiredCommand`, which declares `retiredName` and
`replacements` and never parses argv - so a retired name refuses identically whether or not V1 flags
are passed alongside it. A retired command file contains those two statics and a description,
nothing else.

`launch:functions` is a retired **topic name with a live child**: `launch:functions:serve` still
routes to its own command. `test/integration/retired-commands.test.ts` pins one case per retired
name and pins that the child is still reachable; do not collapse those into one parametrised case
that a rename could silently shrink.

**`projects:delete` and the confirm order.** The guarantee is precise: **nothing is changed before the
gate** - declining, or running without a TTY and without `--yes`, never sends the `DELETE`. It is not
"no request before the gate", and it cannot be: choosing the project is itself a read. The organization
picker lists organizations, the project picker lists projects, and `--project <name>` is resolved to a
uid by scanning the organization, all in the resolution chain before `run()`. `run()` then fetches the
project and only then asks `Are you sure you want to delete this project?` - the wording the
Contentstack CLI uses for its own deletes, which names no project. The fetch stays so a project that
does not exist is reported before the user is asked, not after they have said yes. Declining prints
the yellow `Project not deleted.` and exits 3 (`EXIT_CANCELLED`) without the `Error:` line a
`CancelledError` would print; Ctrl-C at the question is still a `CancelledError`. The success line is
the green `✔ Project deleted successfully.`, matching `projects:update`.

**Environment variables (`launch:variables:*`).** `set` and `unset` call the per-variable
`PATCH .../environments/:uid/variables` (`VariablesApi.patch`, CL-7179) with a body of `{set: [{key, value}]}`
or `{unset: [key]}`, never both, so the CLI no longer reads the environment to merge and cannot overwrite a
concurrent change to another key. The server merges under a compare-and-swap and its response carries keys
only, which the CLI ignores. `unset` reads the environment once, before it asks, to name it in the
question and to work out whether each `--key` is a variable or a secret, and reads `GET .../secrets` only when at least one
`--key` is not a held variable (a variables-only unset makes no secrets read, so a refused or missing secrets route cannot block it),
and refuses a key that is neither with exit 2 before any prompt (a secrets read the API answers with a 403 or 404, other than the
session-timed-out 403, counts as holding no secrets, so a mistyped key is reported as not set instead of the read's permission message;
any other failure of that read, such as a 5xx, a 429, the session-timed-out 403 or a failure with no API answer, fails the run with exit 1 and writes nothing, via
`isForbiddenOrMissing` in `src/transport/errors.ts`, which `variables:list` shares); a key that disappears after that
read comes back as 404 `KEY.NOT_FOUND`, which `VariablesApi.patch` rewords to the same not-set usage error
(`variable.errors.ts`). A 409 `CONCURRENT_UPDATE` (the server gave up after its retries) exits 1 with advice to run the
command again; `PATCH_EMPTY` and `CONFLICTING_KEYS` cannot be sent by this CLI and read as a CLI bug. A PUT or
a UI save racing a PATCH is still last-writer-wins on the whole array, by design on the server.

`collectVariables` in `src/variables/variable.sources.ts` is the one resolver: stack (`--from-stack`), then
`--dotenv`, then `--var`, later wins, and the summary line names every source's new keys and every override.
With no source flag, `set` on a terminal shows the `Add variables from` checklist (`chooseSources` in
`src/variables/variable.chooser.ts`, shared with the create commands, which add a `Skip` choice); ticking nothing
prints a yellow `Skipped adding variables.` and sends nothing (sources that supply no variable print a yellow
`No changes made.`). Without a terminal, `set` auto-detects `.env.local` then `.env`
under `--data-dir`, always printing the file it chose, and fails with exit 2 when there is none. A bare `--var KEY` is a hidden prompt on a terminal, a stdin read for exactly one bare key without one, and
exit 2 naming `--var <KEY>=<value>` and `--dotenv <path>` for two or more. The API refuses an empty value, so `KEY=` is a usage error naming
the key, and an empty value inside a dotenv file is skipped with its key reported. No value reaches stdout, a
prompt message, a confirmation or an error: `list` masks through `REDACTED` and shows a secret as `(write-only)`, and a failed `PATCH` is worded from
`ENVIRONMENT_ERROR_MESSAGES`. A code with no entry there falls back to the API's own message, which the
service words from keys at most, never from a value (CL-7179). The stack and delivery-token lookups behind
`--from-stack` walk the Management API 100 per page and raise `CmaScanLimitError` after `MAX_PAGES` pages rather
than return a truncated list.

`set --secret KEY` (repeatable, or `--secret A,B`; one key per occurrence, so a value typed after it is a stray argument,
exit 2) marks keys write-only and still sends **one** `PATCH .../variables` with `set` for the variables and `secrets`
for every secret with a value, so all of it is saved or none of it. `--secret` counts as a given source: no source
chooser, no `.env` auto-detection, no `Using variables from` line. `VariableSetter.setWithSecrets` takes a key's value
from `--dotenv <file>`, `--dotenv -` (the dotenv text on standard input, read only when `--secret` is given; without it `-`
is a file named `-`) or `--from-stack`, else a masked `Value for KEY (1/2)` prompt on a terminal, else one piped value
(`readWithin`: 30 s for the first byte to arrive, after which the producer may take as long as it likes to finish). Every check runs before the first write and, where possible, before the first prompt, in
`src/variables/variable.secrets.ts`: a key twice, a key in both `--var` and `--secret`, a bare `--var KEY` or a second key that needs
standard input without a terminal (each exit 2), a move without a terminal and without `--yes` (exit 2), a held variable that moves while keeping a stored value that spans several lines (exit 2), an empty,
multi-line or over-10000-character value (the server's per-value cap), the combined 128 entries and, per request, 14336 bytes of the keys and values this run sends (the
server stays the authority on the environment-wide size). With `--dotenv -`, any key of the stream that `--secret` does not name is a
usage error naming the keys, since it would otherwise be saved as a readable variable; a `--dotenv <file>` or `--from-stack` keeps
sending its other keys as variables. The client-exposed-prefix warning for a `--secret` key prints once the key checks have passed,
before the first prompt or standard input read. A new secret and a replaced secret ask no confirmation. A 409 `KEY.CONFLICT` names each `set` key that is
a held secret (`KEY is a secret.`), else shows the API's own message; the server moves a `secrets` key that has become a variable
instead of refusing it, so a 409 never names one. A `--secret` run reads the environment and `GET .../secrets` first, before any source is read or any prompt is shown, so a
`--secret` key that is a held variable is a move (below); a run without
`--secret` reads nothing. The summary is one line per kind (`1 variable set`, `1 secret added`, `1 secret updated`,
`1 variable moved to secrets`), never a value.

A `--secret` key that is a held variable is a **move** to secrets, not an error, and `variables:set` declares `--yes` for it.
On a terminal each move asks first (`variable.move.ts`): a three-choice list (keep the current value, enter a new value, cancel)
when no source gives the value, a plain confirm when `--dotenv` or `--from-stack` does; cancel or no leaves that key exactly as
stored and drops its source value, the run goes on, and a run with nothing left prints the yellow `No changes made.` `--yes` skips
the question. Without a terminal a move needs `--yes` (exit 2 before any write or stdin read), never reads standard input and keeps the
stored value unless `--dotenv`, `--dotenv -` or `--from-stack` gives a new one; a move key missing from a `--dotenv -` stream is not an
error. The write order is one `PATCH` carrying the secrets and the moves with a new value, then, only after it succeeds, one
`POST .../secrets/from-variables` (`SecretsApi.moveFromVariables`, keys only) for the moves that keep their stored value. A stored
value that spans several lines is refused (exit 2, before any question) because the server cannot keep it as a secret. A stored value
that is empty, blank or null is refused the same way (exit 2, before any question or write; `assertStoredValuesNotEmpty` in
`variable.secrets.ts` throws `emptyMoveError`) when the move keeps it, because an empty value can't become a secret; a new value from
`--dotenv`, `--dotenv -` or `--from-stack` replaces it, so that move is not refused. A move counts once in the 128 entries. When the `POST` fails after the `PATCH` was saved, the
summary lines for what was saved print first, then one line per key left a variable (`KEY was not moved to secrets.` when the API
refused it with a 4xx other than 408, `KEY: the move was not confirmed. Check with launch:variables:list.` for any other
outcome: no answer, a malformed answer, a 408 or a 5xx), the reason is said once in the
error, and the exit code is 1. `src/core/secret-input.ts` holds the secret input pieces `variables` uses (`readWithin`, the stdin timeout error, whose
hint names `launch:variables:set --secret <KEY>`, the empty-value error and the client-exposed-prefix warning) because
`variables` may not import `secrets`.

`variables:list` fetches the environment and `GET .../secrets` and prints one `KEY | TYPE | VALUE | UPDATED` table: a
variable row is `variable`, masked, with the environment's `updatedAt`; a secret row is `secret`, `(write-only)`, with the
secret's own `updatedAt` (`-` when absent). `pageOfVariables` pages both lists in memory together, variables first, so
`--limit`/`--skip` and the `Showing a-b of n` footer count both; a secrets read the API answers with a 403 or 404 (not the session-timed-out 403, which fails the run) still prints the
variables table, then a yellow warning line with the read-failure wording and exit 0. `variables:unset --key` sends the variable keys in one `PATCH .../variables {unset}` (none when there are
none) and each secret key as its own `DELETE .../secrets/<key>`, one result line per key. A declined unset names each key by kind (`Variable DEBUG and secret DB_PASSWORD not removed.`), and a refused variables PATCH
names each variable (`Variable DEBUG was not removed.`) while the reason is said once, in the error; when a secret delete then fails with no API answer
the run stops with `SecretsRemovalStoppedError`, so the patch's refusal reason is printed on its own line before it. A secret delete the API refuses
is reported and the rest are still attempted (`SecretsNotRemovedError`, exit 1); when the variables PATCH was refused as well, one
`RemovalFailedError` (exit 1) names the variables and the secrets left in place; a delete that fails without an API answer
stops the run (`SecretsRemovalStoppedError`, which also lists the variables already removed). These error classes live in
`src/variables/variable.errors.ts`, beside the only code that throws them.

`projects:create` and `env:create` take `--var` and `--dotenv` and reach the same resolver through
`EnvironmentBuilder`, which asks last - after Contentstack Authentication, where V1 asked - with no auto-detection.
With neither flag it offers a checkbox over the sources plus `Skip adding environment variables`, which cannot be
combined with the others; a bare Enter with nothing ticked skips the same way, and without a terminal it sends an
empty list. There is no `--no-vars` flag: variables are never required, so a fully flagged create on a terminal
stops only at that checkbox, and a pipe or CI run skips it.

`projects:create` and `env:create` also take `--secret`, repeatable or comma separated (`--secret A --secret B`,
`--secret A,B`), key only. The flag is `multipleNonGreedy`, so a word after a key (`--secret KEY value`) is an
unexpected argument that exits 2, never a second key, and both create commands pass parse failures through
`asSafeCreateFailure` so no argv token is echoed. Its value comes from a masked prompt on a terminal, or from standard input when there is
a single `--secret` and no terminal, never from argv; `--dotenv` and `--from-stack` always give variables, whether
or not `--secret` is passed. The secrets go in `secrets: [{key, value}]` on the create-environment body (and in
`environment.secrets` of `POST /projects`), next to `environmentVariables`, with no follow-up secrets call, and
`variablesForCreate` returns both lists. Usage errors are raised before the create's own requests (the project read,
framework detection, the upload and the create POST), but after the lookups the resolution chain makes for `--org`,
`--project` and `--env`, because the chain resolves every input before `run()`. `secretFlag`
(`src/variables/variable.rules.ts`, a `static rules` entry) refuses `KEY=value`, `KEY:value`, a repeated key, `.` and
`..`, and a key also given by `--var` or by `--from-stack` (`STACK_VARIABLE_KEYS`). `prepareSecretInput`
(`src/variables/variable.secrets.ts`), which `EnvironmentCreator` and `ProjectCreator` run first, refuses a key that
is also in the `--dotenv` file (an empty value counts), more than one secret without a terminal (the error, `SECRETS_WITHOUT_TERMINAL_MESSAGE`, says to create it with one `--secret`, then names
`launch:variables:set --secret <KEY>` for each remaining key; that flag was delivered by CL-8991), a bare `--var KEY` beside a secret without a terminal (both read
standard input), and an empty or multi-line piped value. It reads the one piped value before those requests, so a
stalled pipe ends in `SecretInputTimeoutError` with nothing created; raised from a create command it says to pipe the value into
that same command (`launch:env:create` or `launch:projects:create`) with `--secret <KEY>` (`createPipeExample`). On a terminal the values are asked
last, after Contentstack Authentication, as `Value for A (1/2)`; `--secret` alone skips the `Add variables from`
checklist, and a prompt-only run offers `Add secrets (write-only)` there, with its own wording (`PROMPT_KEY_WORDING`, `chosenVariableError`) that never names
`--secret`. A key with a client-exposed prefix prints
`clientExposedWarning`. `EnvironmentsApi.create` and `ProjectsApi.create` word the secret key conflict, the
multi-line value and the combined 128-entry / 14 KB limits with the secrets wording only when the request carried
secrets, and mask every secret value in the error they rethrow (`asRedactedFailure`). The create summary names the
secret keys and never a value.

**`--from-stack` and `--alias`.** `--from-stack` is a bare flag on `variables:set`, `projects:create` and
`env:create`; `--alias <name>` (`-a`) names a delivery token saved with `csdx auth:tokens:add`, and is a usage error
without `--from-stack` (`aliasRequiresFromStack`). With an alias the token is read from the `tokens` config object
(indexed by alias, so a dot in the alias is safe) and must be a delivery token with an environment. Without an alias
a terminal gets a stack picker then a delivery-token picker (names only); without a terminal it is a usage error
naming `--alias`. The five variables come from `GET /cms/environment-variables` (API host and CDN, scheme stripped)
plus the stack's API key, the token and its environment. `src/stacks/` owns the Contentstack stack lookups through
`CmaSession.fetchStacks` / `fetchDeliveryTokens`, which page 100 at a time. `fetchStacks` scopes by organization on the
stack handle (`stack({ organization_uid })`), which the SDK sends as the `organization_uid` header and an `org_uid`
query filter (inside `query()` it would be a plain query parameter), and `StacksApi.list` also drops
any stack whose `org_uid` names another organization; `variables` may import `stacks`,
`environments` and `secrets` and nothing else (`RESOURCE_EDGES`). A delivery token value is never printed or logged.

Two harness traps. `@oclif/test`'s `runCommand` joins argv with spaces and splits it again, so a value containing a
space must be passed pre-quoted there (`'"MSG=hello world"'`); the real parser keeps it whole, which
`src/variables/variable.inputs.test.ts` proves against `Parser.parse`. And a test that lets a bare key reach the
non-terminal path reads the real `process.stdin` and hangs the run, so such a test must answer on a terminal or
fake `readStdin`.

**A prompt never answers with something that is not on its list.** Two mechanisms, chosen by
whether the choices need searching. `askOption` in `src/core/prompt.ts` is the
default and the only choice helper left; the two prompts that still need a search box build their
payload inline.

*Almost every prompt takes no typed text at all.* `askOption` asks `type: 'list'`, which moves only
on an arrow or a digit and ignores every letter, so text can never become the answer and nothing
needs validating. Every choice prompt (`askOption`, and the checkbox `askChoices`) passes `loop: false`, so the
arrow stops at the last entry instead of wrapping to the first, and a `pageSize` of the choice count
capped at `PROMPT_PAGE_SIZE` (7), so a list of seven or fewer shows whole and anything longer - the
eleven framework presets, the env:update checklist - scrolls seven at a time in a fixed window. `askChoices` refuses an empty selection at the prompt, naming <space>. Project type, branch, Framework preset, Response mode and Contentstack
Authentication are all asked this way. Prefer it: the `❯` always shows what Enter will take, where a
search box hides the list the moment the filter matches nothing. The branch picker is on this side
despite fetching `PICKER_PAGE_SIZE` branches, because `noteTruncation` already prints the escape
hatch for a repository with more (`Use --branch to reach any of them.`).

*Only the organization and project pickers stay searchable, and they refuse what is not on them.*
Both can run to `PICKER_PAGE_SIZE` entries with no flag that is cheaper than searching, so they keep
`type: 'search-list'`, where the typed text filters and is not an answer in its own right. The
upstream prompt treats a submission that filtered everything away as an answer anyway, and the CLI
then carried that text onwards - the
project picker sent `my-site` to the API as a project uid and got `No project found`, and before
Contentstack Authentication became a list, typing `yes` at it answered a two-option
`enable`/`disable` question with neither, which `csAuth === 'enable'` read as **disable**: the user
asked for login protection and silently got none. `launchSearchList` in `src/core/search-list.ts`
closes that once, for every search list the CLI issues. On a submission with no filtered match,
`answerFor` resolves the typed text against the full choice list by exact `name` or exact `value` -
so a uid typed in full still works, which is what the organization picker documents - and otherwise
answers with an `UnlistedAnswer`. The wrapper installs `refuseUnlisted` over `this.opt.validate` in
its constructor, so that answer never leaves the prompt: inquirer renders `"my-site" is not one of
the options. Pick one from the list.` and asks again. A caller's own `validate` is wrapped, not
replaced, and still sees every listed answer.
The same wrapper makes the pickers scroll like the lists: `PROMPT_PAGE_SIZE` rows at a time, and the
arrow stops at the first and last entry. Upstream, the up and down arrow handlers wrap round and the
bundled inquirer 3 paginator repeats the list three times to look endless, so the wrapper overrides both
arrow handlers and swaps the paginator for `pageScroller`.

*Lists and checklists scroll through inquirer 12's own paging.* `list` and `checkbox` are inquirer's own prompts,
paged from the `loop: false` and `pageSize` that `scrolling` in `src/core/prompt.ts` passes; only `search-list`
goes through `pageScroller`. inquirer draws no hint, so `scrolling` adds one for more than `PROMPT_PAGE_SIZE`
choices: each choice carries `MORE_CHOICES_HINT` as its description, which inquirer draws under the page, above the
tip it prints itself, and a theme dims it. `src/core/prompt.test.ts` pins it through the real registry.

Together these are the prompt-side twin of `oneOf` on the flag side (`--cs-auth yes` has always been
exit 2); the two now agree, and no prompt module needs its own check.

**The organization prompt.** `--org` resolves flag -> `.cs-launch.json` -> prompt (TTY only), and
the prompt is `promptForOrganization` in `src/organizations/organization.prompt.ts`, so every command
that declares `org` inherits it. The management service has no organization-listing endpoint, so the
lookup reads the **Contentstack Management API** through the management SDK, as V1 did:
`src/transport/cma-client.ts` opens one SDK client per command on the region's `cma` host and adapts
it to the narrow `CmaSession` interface, and `OrganizationsApi` in `src/organizations/organizations.api.ts`
is the repository over it. `organizations` is a resource folder like any other, so `core` never imports
it and `layering.test.ts` lists it with no outgoing edges.

- **Paging.** `fetchAll({ limit: 100, asc: 'name', include_count: true, skip })`, advancing `skip` by
  100. It stops on a page shorter than 100 (an empty page included) or once `skip + items` reaches the
  reported `count`, and after `MAX_PAGES` full pages it raises rather than loop.
- **OAuth scope.** When the session carries `oauthOrgUid`, only that organization is fetched and it
  is used without asking; a line says which one.
- **Failure** of either call is an `OrganizationLookupError` (exit 1) in the CLI's own words, never a
  raw SDK error, and it suggests `--org`.
- The picker labels each organization by name and resolves to its uid. Text typed at the search list
  that matches neither a uid nor a name is refused at the prompt itself, by the shared search list
  below; the usage error in `promptForOrganization` stays as the backstop for a `ux` that answers
  with something unlisted anyway.

`MissingInputError` names only the remedies that exist for the flag it is about: "set it in
`.cs-launch.json`" only when the spec has a `configPath`. It never tells the user to run in an
interactive terminal: the message is read in CI, where that is not an option.

**`projects:update` and client-side field limits.** The command sends `PUT /projects/:uid` with
`{name?, description?}` - the only two fields `UpdateProjectInput` declares in
`contentfly-management-service` (`src/projects/models/rest/project.input.ts`). Its limits are read
from that DTO, not from a doc: `@MaxLength(200)` on `name` and `@MaxLength(255)` on `description`,
mirrored as `PROJECT_NAME_MAX_LENGTH` / `PROJECT_DESCRIPTION_MAX_LENGTH` in
`src/projects/project.inputs.ts` and enforced in each flag's `normalize`, so a value from config or
a prompt is checked as well as one from argv.

Supplying either flag is the whole request: the supplied fields are sent as given and the other one
is neither prompted for nor fetched, in a terminal or not. Only when neither flag is supplied, in a
terminal, are both fields prompted for, in order (name, then description): `promptForProjectUpdate`
in `src/projects/project.prompt.ts`. Prompts carry no pre-filled value; a blank answer, or one
equal to the current value (read with one `GET` first), leaves that field out. The length limits are
checked inside each prompt's `validate`, so an oversized answer re-prompts instead of failing. If
nothing is left to send, the command prints a yellow `Project not updated. No changes were entered.`,
sends no `PUT` and exits 0.

Without a terminal nothing is prompted: supplied flags are sent as given, and supplying neither is a
usage error (exit 2) raised in the command's `run()` - the API would answer `BODY_EMPTY`, and a round
trip to be told that is worse than exit 2. It is not a `static rules` entry because a rule runs
inside `init()`, before a command can prompt, and cannot tell a terminal from a pipe. A `--project
<name>` still costs its name-to-uid lookup before the check. Success prints one green
`✔ Project updated successfully.`, whichever fields were sent.

`--name` and `--description` live in `src/projects/project.inputs.ts` because their limits are the
project DTO's. When `environments:*` needs its own `--name`, the flat catalog key `name` is already
taken and the two resources' limits may differ - settle that when the first one needs it rather than
promoting these to `src/core/catalog.ts` now.

**Exit codes.** `src/core/constants.ts` owns them, every Launch error carries its own, and
`LaunchCommand.catch()` is one branch that reads it:

| Code | Constant | Meaning |
|---|---|---|
| 0 | none - oclif exits 0 implicitly | the command did what it was asked to do |
| 1 | `EXIT_RUNTIME` | a runtime failure - `LaunchApiError`, `LaunchNetworkError`, `UnauthenticatedError`, anything oclif handles |
| 2 | `EXIT_USAGE` | a usage error - `UsageError`, `MissingInputError`, a failing cross-flag rule |
| 3 | `EXIT_CANCELLED` | the user declined a confirmation, chose nothing at a picker (`CancelledError`) or pressed Ctrl-C while the CLI was following a deployment's logs, walking server-log pages or following a live log stream (`logs:get`), or waiting for a rollback (`deployments:rollback`) or a cancel (`deployments:cancel`) to take effect |

`launch:functions:serve` is deliberately a plain oclif `Command` rather than a
`LaunchCommand`, because it talks to no API and needs no auth gate, and it is **outside**
this contract on purpose. It started as V1 byte for byte, on the product owner's instruction;
CL-8791 (V2 bug bash) then made it match deployed cloud functions and V2's error output. These
parts are still V1's and must stay so:

- An invalid port exits **1** (`bf9a139`), not the usage code 2.

The approved differences from V1 are these, and only these:

- **An explicit `--port` beats `PORT`** (CL-8965, approved by the product owner, reversing
  `bf9a139`'s precedence). The `--port` flag declares `env: 'PORT'`, so oclif applies the
  order every other flag has - the flag, then `PORT`, then 3000 - and `--help` shows
  `[default: 3000, env: PORT]`. An empty `PORT` falls through to 3000; a whitespace or
  out-of-range `PORT` is refused through the invalid-port path below. V1 read
  `process.env.PORT || flags.port`, so a `PORT` left in the shell silently overrode the flag.

- **Errors go to stderr.** An invalid port calls `this.error(message, { exit: EXIT_RUNTIME })`, so
  `Invalid port number. Use a port between 0 and 65535.` prints **once** on stderr through the shared
  failure path, coloured only on a TTY, and is not recorded anywhere else. A `--data-dir` that does not
  exist (`--data-dir "<path>" does not exist.`), or that is a file, fails the same way before the logger
  is built.
- **A port is decimal digits only**, 0-65535. A `--port` that is hex, exponent, signed,
  space-padded, empty or whitespace, and a whitespace `PORT`, are rejected through that same
  exit-1 path; an empty `PORT` counts as unset and falls through to 3000. V1 read `0x10` as 16 and
  accepted `''` as 0, a random port.
- **No log files.** V1 wrote `logs/info.log` and `logs/error.log` under `--data-dir`; V2 logs to the
  console only and never creates `logs/` or writes under the project folder, whether it is writable or
  read-only, and detects no environment. The project logger (`src/functions/function.logger.ts`) prints
  `info` and `warn` lines to stdout and `error` lines to stderr, and drops `debug`. A V1 `logs/` folder
  already in a project is left alone, and the upload archive still leaves a root `logs/` out.
- **Requests match AWS deployed functions** (`lambda-node-bridge/cf-sv-with-helpers.ts` in
  `contentfly-deployment-agent`), as agreed with CL-8791's reporter. JSON and urlencoded
  bodies are parsed, `text/plain` arrives as the raw string, `application/octet-stream` as a
  Buffer, all up to Lambda's 6mb cap; a request with no body, or a body of any other type, leaves
  `request.body` undefined (CL-8970). Serve reads the body once before the function runs and puts
  it back into the request stream, so a function can still read the raw stream (`for await`,
  `'data'`/`'end'`, `pipe`, a webhook signature check) as well as `request.body` (CL-8970). A
  body the function leaves unread is drained once its response finishes, as Node does, so the
  request still ends and closes; a client that hangs up mid-body is logged as a 400
  `request.aborted`, as body-parser logged it (CL-8970).
  `request.cookies` is the parsed `Cookie` header, or `{}`.
  `request.query` also holds the path parameters, which win over a query value of the same name
  (`/items/abc?id=zzz` → `{ id: 'abc' }`), as on AWS (CL-8970); Azure and GCP (V1) keep them only
  in `request.params`. The query string and an urlencoded body are parsed flat with Node's
  `querystring`, as on AWS (CL-8970): `a[b]=1` stays the key `'a[b]'` and a repeated key becomes an
  array; Azure and GCP (V1) nest them (`{ a: { b: '1' } }`). Routes match exactly, as nginx
  routes a deployed function (CL-8970): case-sensitive (`/Hello` does not run `hello.js`) and with
  no trailing slash (`/hello/` does not either), and a path no function claims gets an empty 404
  instead of Express's HTML page. Deployed, such a request never reaches the function and nginx
  answers it with its own 404 page.
  The project `.env` is loaded before the functions are bundled. Azure and GCP still run the
  vendored V1 server, which leaves text and octet-stream bodies unparsed, gives `request.body` as
  `{}` when there is none, and leaves an empty request stream for a JSON or urlencoded body.
  `res.redirect(url)` answers a bare 307 with the location as given (CL-8970). `res.send`
  takes one argument, as on AWS and Vercel (CL-8970, chosen by the ticket owner): a number
  is sent as JSON with the current status (`res.send(42)` → `42`,
  `application/json; charset=utf-8`; `NaN` → `null`), and a second argument is ignored, so
  Express's `res.send(status, body)` and `res.send(body, status)` forms do not set the status.
  `res.json` takes one argument too and keeps the current status, so `res.json(404, body)` and
  `res.json(body, 500)` answer 200 (CL-8970). Azure and GCP (V1, Express 4) still answer
  `res.redirect(url)` with a 302 and a body, treat `res.send(404)` as a 404 status and an
  invalid one such as `res.send(42)` as a 500, and honour the two-argument forms of `res.send`
  and `res.json`.
  A handler that returns (or whose promise settles) without ending its response is ended for it
  at once with the status and headers it set, as AWS's `finalizeResponse` does (CL-8970). A
  response whose headers were already sent, or that `res.sendFile`/`res.download` is still sending,
  is left for the handler to end; a file send whose callback leaves the response open is ended once
  the callback returns. Once a response has ended, any later change to it (`end` with a body,
  `write`, header calls, a file send, and so `send`, `json` and `redirect`) is ignored with one
  `warn:` line naming the requested URL instead of crashing serve, and a callback passed to it gets
  `ERR_STREAM_WRITE_AFTER_END` or `ERR_STREAM_ALREADY_FINISHED`, as Node does. An `end()` with no
  body is Node's own no-op and is not warned about. Each stream piped into a response is unpiped the
  moment the response ends (or closes first), and one piped into a response that has already ended
  is unpiped at once, so nothing it writes later reaches the ended response or is warned about.
  Serve never resumes a stream the function owns: once unpiped it stays as Node leaves it (paused,
  unless the response's backpressure had paused it and it still has a `'data'` reader), so a pause
  the function holds stays held and a synchronous producer does not run. A stream that `pipe()`
  resumes after the response had ended is paused again, unless another pipe or a `'data'` reader is
  reading it by then and the function had not paused it before piping it. Serve settles only its
  own: a file stream (`fs.ReadStream`, whose reads are asynchronous) that was flowing to a `'data'`
  reader keeps flowing to it, and on the next turn the exchange's own request is resumed so the
  keep-alive connection serves its next request, and a file stream that nothing reads is destroyed
  so it does not keep its file descriptor open. If ending the response fails (an invalid status), or
  a handler throws before its headers were sent, serve logs the error and answers a
  `cache-control: no-store` 500 without the headers the handler had set, dropping the connection if
  even that cannot be sent. So a callback that answers after the handler returned gets an empty
  response, exactly as on AWS. Because serve wraps `res.sendFile`/`sendfile` to track them, Express's
  deprecation warning for the lowercase `res.sendfile` names serve's file, not the function's. Azure
  and GCP (V1) still deliver such a late answer as written, and answer a handler that never ends its
  response with 504 CF005 after the timeout.
- **The cloud-function lines use the CLI's own wording** (CL-9513): `No cloud functions found.`,
  `Cloud functions found:` and `Serving cloud functions at <url>` replace V1's `No Serverless functions
  detected.`, `Detected Serverless Functions:` and `Serving Cloud Functions at <url>`, and the invalid-port
  and missing `--data-dir` lines read `Invalid port number. Use a port between 0 and 65535.` and
  `--data-dir "<path>" does not exist.`; the paths in the function errors are in double quotes.
- **A function that reaches a file outside `functions/` is warned about, not refused**, naming
  the function file that crosses the boundary.
- **Errors name the user's file.** A function that fails to bundle or load is logged as
  `Could not load functions/<file>.js: <cause>` (`FunctionLoadError`), when serve starts and on
  each request to its route. That route answers a bare 502 and every other function keeps
  serving, as on AWS, where each deployed function is its own Lambda (CL-8970). Azure and GCP
  (V1) run every function in one server, which fails to start, so every route answers 500 CF001.
  A package that is not installed still stops serve: it is `MissingPackageError`, naming the
  importing file and the package and saying to run `npm install`. Each function is bundled with
  a source map into a temporary `.mjs` file and imported by file URL, not from a `data:` URL, and
  serve enables Node's source-map support, so a handler's stack trace points at
  `functions/<file>.js:<line>`.
- **`require`, `__dirname` and `__filename` exist in every function**, as in the CommonJS bundle a
  deployed AWS function is (CL-8970). The first line of each bundle defines them: `__filename` is
  the function's own file (its real path), `__dirname` its folder, in every module of that
  function, and `require` is Node's own, made for that file, so `require(name)` with a computed
  name works. Rollup never gives a bundled top-level declaration one of these names, so a function
  that declares its own `__dirname` keeps it. A `require('./file')` or `require('pkg')` with a
  literal name inside an ES module is bundled relative to the file that requires it, as esbuild
  does when the function is deployed; inside `try`/`catch` it is left to run time. Deployed,
  `__dirname` is the bundle's folder (`/var/task`), where only the bundle exists. Azure and GCP
  (V1) leave all three undefined in an ES module function. `import.meta.url` is still the
  temporary bundle file.
- **Loopback by default, `--host` to opt in** (CL-9712, VULN-0006). V1 called `listen(port)` with no host, so
  serve answered on every interface with no authentication and the project's `.env` loaded. Serve now listens on
  `127.0.0.1` and `::1` only, on the same port (a port of 0 is resolved on `127.0.0.1` and `::1` reuses it). A
  machine without an IPv6 loopback (`EAFNOSUPPORT`, `EADDRNOTAVAIL` on `::1`) serves on `127.0.0.1` alone, silently;
  any other `::1` failure closes what was opened and fails. On macOS only (`process.platform === 'darwin'`), a
  non-zero port is first probed on the wildcard (`::`, or `0.0.0.0` where IPv6 is missing), because there libuv's
  `SO_REUSEADDR` lets a loopback bind succeed beside another process's wildcard listener on the same port; a busy
  wildcard raises `PortInUseError` like a busy loopback. The probe is a bare `net.createServer()` with no handlers,
  closed whether it binds or fails - never the Express app, which is bound to a wildcard address only when that
  address is the `--host` value. No other platform probes, and an explicit `--host` is never probed. `--host <address>` (no short flag, no environment
  variable, no default) listens on exactly that one address and never falls back; it takes an IP address
  (`net.isIP`) or an RFC 1123 hostname whose last label is not a number, decimal or `0x` hexadecimal, so the
  shorthand Node would bind as an address (`0`, `127.1`, `2130706433`, `0x0`) is refused: `0` and `0x0` are
  `0.0.0.0`. Anything else (empty, whitespace, a scheme, a port, brackets, a slash) exits 1 with `Invalid host
  "<value>". Use an IP address or a hostname.` before anything starts. `CloudFunctions.serve` applies the same
  `isValidHost` rule itself and throws `InvalidHostError` before anything binds, so an empty string, which Node
  treats as every interface, cannot reach `listen` through `Contentfly.serveCloudFunctions` either; only
  `undefined` means the loopback default. `--host 0.0.0.0` is IPv4 only, unlike V1's
  dual-stack all-interfaces bind; `--host ::` is the dual-stack form. No environment variable, `HOST` included, can
  widen the bind. The startup line prints `http://localhost:<port>` by default and `http://<host>:<port>` with
  `--host` (an IPv6 address in brackets). A well-formed host that cannot be bound surfaces Node's own error text.
- **A busy port** raises `PortInUseError` and exits 2 with a clean message (V1 crashed on an
  unhandled `error` event), and **filepath validation is linear-time** (V1's regex took 41
  seconds on a plausible 40-character filename).
- **`--type` is new.** Its options are `cloud` and `edge` and it has no default, so `--type cloud` serves
  exactly what no `--type` serves. Any other value is oclif's parse error and exits 2.
- **`--type edge` runs `functions/[proxy].edge.js` in workerd** (CL-9538), through Miniflare. `serve.ts` loads
  `src/functions/edge/edge-runtime.ts` with a dynamic `import()` only for `--type edge`, and that module reaches Miniflare only
  through `loadMiniflare` (`src/functions/edge/load-miniflare.ts`), so `--type cloud` and no `--type` never load either. `miniflare` is an exact
  pin under `optionalDependencies`, and `test/integration/package-dependencies.test.ts` accepts a package there only when
  `load-miniflare.ts` is the one file requiring it. Miniflare pins its own `undici`, `ws` and `sharp` exactly, at versions
  Snyk reports as fixable, so `overrides.miniflare` in `package.json` raises those three for this repository's own install and
  its Snyk gate. npm applies `overrides` only when the repository is the root of the install, so a plugin installed from the
  registry still gets the `undici`, `ws` and `sharp` that miniflare pins. Drop the override once a miniflare release pins
  patched versions of all three. Miniflare runs a router worker (`src/functions/edge/edge-router.ts`, first, the entry on
  `127.0.0.1:<port>`) in front of a `user` worker (the launcher around the bundle, compatibility date
  `EDGE_COMPATIBILITY_DATE`, no compatibility flags, binding `HTTPStreamingEnabled: 'true'`). The router sets
  `CF-Connecting-IP` to `127.0.0.1` and answers `500 Internal server error CFL-0001` when the user worker throws or returns
  no `Response`; a project with no valid edge function runs the router alone, which answers every request `502 No origin.
  Run with --origin <url> or without --type to reach your app.` The user worker's `outboundService` answers a request to the
  serve host and port with the same 502, so `fetch(request)` never loops into the edge, and sends every other url to the real
  network. Everything lives in one folder under the OS temp folder (the bundle, the worker modules and Miniflare's own
  temporary folder, which `serveEdge` redirects there while it constructs Miniflare); nothing is written in the project, with no
  persistence and `cf: false`. `serveEdge` is a library module: it starts the runtime and returns `{ stop }`, never calls `process.exit`
  and installs no signal handler. `stop()` disposes Miniflare and removes the folder, and a synchronous `exit` listener removes
  the folder if the process ends any other way. `serve.ts` owns the process end: it listens for SIGINT/SIGTERM/SIGHUP before
  starting the runtime, calls `stop()` and then exits 130/143/129, reporting a failed stop on stderr. `serveEdge` also removes the
  signal listeners Miniflare installs for itself, because they exit the process at once, before an asynchronous cleanup can finish. Failures: Windows on Arm, checked before anything loads, a missing
  `miniflare` and a bundle failure exit 1; a port in use exits 2 (`assertLoopbackPortFree` probes `127.0.0.1` first, after the same macOS-only wildcard probe the cloud path uses, so
  workerd never prints its own fatal error). `--type edge` always listens on `127.0.0.1`, so `--host` carries an oclif `relationships` rule that refuses it with `--type edge` (exit 2); the help text says `--host` applies to cloud functions only.
  The outbound handler is built from Miniflare's own `fetch` because the global `fetch` does not accept Miniflare's `Request`.
- **A launch.json mistake reads as it does in the deployment log** (CL-9537). `loadLaunchJson`
  applies the deployment's rules and throws `LaunchJsonError` with `launch.json error: ` and the
  deployment's own text, so these messages follow the deployment rather than the CLI's wording
  rules: schema messages keep its validator's form, names in single quotes
  (`missing properties: 'source' at /redirects/0`). Two exceptions are deliberate. When several parts
  of the file are wrong, the CLI reports the first real error, where the deployment can print an
  empty message or a wrapper; and a number a float64 cannot hold reads `the number <n> is out of
  range` instead of the deployment's Go decoder text. Number forms such as `301.0`, duplicate keys,
  invalid UTF-8 and nesting past 10000 levels are not copied. Both files are on the CL-9513 list in
  `test/guards/message-wording.test.ts`, so the rest of the style rules still hold.

`src/commands/launch/functions/serve.test.ts` pins the port precedence through oclif's own parser
(flag over `PORT`, `PORT` without the flag, an empty `PORT` falling through to 3000), and
`test/integration/functions-serve-port.test.ts` pins an invalid port and its single stderr message
end to end.

A declined confirmation is a deliberate "no", not a failure, so it does not share code 1 with an
API 500 - a CI log has to be able to tell those apart. 130 would claim the process was killed by
SIGINT, which is not what happened.

A new error type subclasses `LaunchError` in `src/core/errors.ts` and declares its
`exitCode`; it needs no change in `LaunchCommand`. An error that means a contributor wired
a command wrongly stays a plain `Error` - `InputDependencyError` is the example - because
it is a bug report, not a CLI outcome.

**Auth.** One `AuthStrategy` is chosen once per command, by a factory that reads
`authorisationType` a single time: `BasicAuth` sends `authtoken` and answers a refresh with
`SessionExpiredError` ("Your session has timed out. Run csdx auth:login to continue."),
`OAuthAuth` sends a bearer token and refreshes with `compareOAuthExpiry(true)`.
Anything that is neither `BASIC` nor `OAUTH` is an `UnauthenticatedError`, which matches
cli-utilities' own `isAuthenticated()`. Nothing else may read `authorisationType`.

A refresh is triggered by an HTTP 401 **or** by a non-2xx body whose `error_message`
contains `access token is invalid or expired`, which is the shape some Contentstack
services answer with; either way it happens at most once per request. A 401 whose error code is in
the `launch.GIT_PROVIDER.` namespace is **not** a session problem - `POST /projects` answers 401 when
Launch cannot reach the user's GitHub account - so it never triggers a refresh or a resend, and it is
reported with the CLI's own GitHub wording rather than "run csdx auth:login".

**Transport failures.** `createUtilityHttpClient` disarms the cli-utilities response
interceptor, which carried four behaviours, so our layer owns all four. The proxy
diagnostic and the body-triggered refresh above are reimplemented; the BASIC session
wording is reimplemented as `SessionExpiredError`; the interceptor's **method-blind**
one-shot retry is deliberately not, because it repeated POSTs. In its place
`diagnoseTransportError` turns any transport failure into a `LaunchNetworkError` carrying
CLI wording and a `retryable` flag, and `RetryPolicy.shouldRetryTransportError` retries one
only on an idempotent method, on the same budget as a 429. `test/integration/transport-socket-hangup.test.ts`
proves on a real socket that a POST is put on the wire exactly once.

Every request carries a timeout (`DEFAULT_REQUEST_TIMEOUT_MS`, 60 s; `requestTimeoutMs` overrides it),
so a server that accepts the connection and never answers cannot hang a command or push the deployment
watcher past its deadline; the abandoned request is a retryable `LaunchNetworkError` for GET/HEAD and a
one-shot failure for anything else. GET and HEAD are also retried on 502, 503 and 504, never a
mutation, because the server may already have acted on it. A `Retry-After` given in whole seconds
lengthens the wait up to `MAX_RETRY_AFTER_MS` (30 s); an HTTP date or anything unparseable falls back
to the policy's own backoff.

A request can opt out of retrying a 429 by code: `RestRequest.noRetryCodes` lists the error codes whose 429
is final, and `RetryPolicy.shouldRetry` takes the codes the answer carried and refuses to retry when any is
listed. It is per request, so a 429 with any other code, or with no code, and every request that sets nothing,
still retries on the usual budget. Only `CacheApi.purge` sets it, with
`launch.ORGANIZATION.REVALIDATE_RATE_LIMIT_EXCEEDED`: that quota is a fixed UTC day already spent, so a retry
only delays the error and can never succeed. `test/integration/transport-retry.test.ts` proves on the wire that the
quota 429 is sent once and an ordinary 429 is sent `maxRetries + 1` times. `launch:cache:purge` rewords a 403 from
the purge whatever its code (`asPurgeFailure`), and any other failure as `The cache purge could not be started: <reason>`
when Launch's 4xx answer (not a 429) names a reason (its first usable message, minus closing marks), or `The cache purge could not be
started. Try again.` when it names none, and a 404 from its environment read as the usage error `No
environment with UID "<uid>" found in this project.` (exit 2), so a foreign environment is refused before any POST.

`launch:cache:purge` takes `--path`, `--tags` or `--hosts`. A trailing `/*` on `--path` is the only prefix form - it is
sent as one request, `{ path: "/blog", isPrefix: true }` - and there is no `--prefix` flag (removed in CL-8965 so no flag
works only alongside another); oclif refuses it as an unknown flag, exit 2.
Two or three criteria are refused by `atMostOneOf` in the resolution chain. **None** supplied is not a rule: a rule
runs in `init()`, before the command can read the environment's domains or prompt, so `run()` refuses it with the
same `Pass exactly one of ...; none was supplied.` wording (`oneOfMessage`) when there is no terminal, before any
request, and on a terminal asks `What do you want to purge?` (`promptForCriterion`, `src/cache/cache.prompt.ts`): Path
(then the path, then `Purge everything under this path? (prefix match)`, default no, skipped for a typed `/*`), Cache
tags (the `--tags` normaliser, no maximum) or Hostnames (a checkbox of the environment's own domains as bare hostnames,
left out when it has none). The domains come from the environment `run()` reads first, so the prompt costs no request.
The success line is one `✔ Cache purge initiated for ...` line.

A proxy URL shown in a diagnostic has its `user:…@` part removed first (`withoutCredentials`), and
`https_proxy`/`http_proxy` are read as well as the uppercase names.

The proxy an upload or a live-log stream goes through comes from `proxyConfigForHost`
(`src/transport/proxy-config.ts`): NO_PROXY wins, then `csdx config:set:proxy`, then the uppercase
HTTPS_PROXY or HTTP_PROXY. It is a local copy of cli-utilities' `getProxyConfigForHost`, which that
package does not export from its root. Import only from the root of `@contentstack/cli-utilities`, never
from `@contentstack/cli-utilities/lib/*`: the plugin runs against whichever cli-utilities csdx ships, so an
internal file path can move under it.

An API error body is untrusted input. `parseErrorEnvelope` reads it entry by entry and keeps only a
string `code` and a string `message` from each, so a malformed body falls back to the status wording
rather than surfacing `[object Object]` or a code of the wrong type. The management service sends a
validation failure **field-named** - `errors: [{ "<field>": { code, message } }]`
(`all-http-exception.filter.ts`) - and an entry with exactly one key whose value is an object is read
that way, keeping the field name; without it every validation 400 read "request failed with status
400".

A 403 that is a plain permission refusal — code `launch.FORBIDDEN_RESOURCE`, or an envelope with no code — reads
`Permission denied. Ask an organization admin for access.` whatever Launch's own text says (`LaunchApiError`). Any other
403 code names its own cause (the services also send 403 for limits such as `launch.ENVIRONMENT.LIMIT_REACHED` on a
project create, and for Git provider refusals), so it keeps the service text unless the repository maps it; a mapped code
and `cache:purge`'s own 403 wording win over both. A final 403 whose body says the access token is
invalid or expired is still a `LaunchApiError` with status 403, worded `The session has timed out. Run csdx auth:login to
continue.` (`refusalError`). A code-shaped message (`launch.AREA.CODE`) with no `code` field is used only to look the wording
up (`wordingCodeOf`); `LaunchApiError.code` stays as the service sent it, so retries, refreshes and not-found handling are unchanged.
A field-keyed rejection whose message is only `Bad request` reads `The request was not accepted: <field> is not valid.`

**The `.cs-launch.json` file.** `ProjectConfigStore` owns it. `load()` returns a typed
`ProjectConfig`, applying the v1 rule that several branch blocks are usable only when they
agree on one project. A resolution spec addresses it by a key of `ProjectConfig`, never a
dotted string. `load()` keeps only the two keys a resolution spec can read - `uid`
and `organizationUid` - and only when each is a string or `null`, so a number in the file is
absent rather than a value that reaches a request header. `save()` has one caller, `projects:create`,
which records the project it created. It merges into every branch block, keeping every other key it
finds there; it writes a single `project` block into a missing file or one holding an empty object; it refuses, as a
`UsageError`, to overwrite a block that already names a different project; and it **never
overwrites a file it cannot parse as a config object**: invalid JSON, an array or any other non-object root, or a path it cannot read is a
`ConfigFileError` (a `UsageError` that also carries a short `reason`, such as "it is not valid JSON"), whether or not the user named the path. The create
prints "Project created, but config file <path> could not be saved: <reason>", tells the user to replace the file's content (or create the file) with the JSON it shows, and still exits 0, because the project exists; losing a user's file to recover
from a typo in it is the wrong trade. A missing file is simply written fresh.

`LaunchCommand` reads the default-location file only when a resolution spec first needs a value from
it (`projectConfigLoader`), so a V1 file whose branch blocks disagree does not block a command whose
flags already supply everything; a file named with `--config` is still read at once.

**The config-file notice.** When any input came from the file, `LaunchCommand.init` prints one line
to **stderr** (`writeToStderr`), so a captured stdout such as `url=$(csdx launch:site:open …)` holds
only the command's own output, worded by
`configSourceNotice` in `src/core/project-config.ts` from the `configLabel` of each such input and the
**full path** of the file actually read (a relative `--config` is resolved first): `Using the
organization and project UIDs from /Users/me/site/.cs-launch.json.` (one input: `Using the project UID
from …`). It is the first line a command prints. There is no `info:` prefix; only the path is cyan -
the one style here that means neither success (green) nor warning (yellow) - and only when
`outputIsTTY`; the rest of the line is plain. It names no uid and no override hint by decision, prints
with or without a terminal, and says nothing when every value came from a flag, a prompt or a
default. `resolveInputsTraced` is what reports where each value came from; `resolveInputs` is the
same resolution without the sources.
The notice is also printed before a resolution error, naming every input whose value was read from the file
before the failure, even one whose lookup then rejected it (`sourcesOfFailure` in `src/core/resolve.ts` reads them
off the error, which is otherwise untouched). On that path `resolveLaunchContext` writes it itself, because `init`
never returns; it is not written when the error is a `CancelledError` (Ctrl-C at a prompt).

The store's second constructor argument says whether the path was one the **user named**.
At the implicit default path a missing or unreadable file is simply an empty config; at a
path the user passed with `--config` it is a `UsageError` naming the path, because silence
there produced "Missing required value for --org" for a typo, a directory and a corrupt
file alike.

**Pagination constants.** `src/core/constants.ts` owns four numbers and they are deliberately not
one number reused four times. `contentfly-management-service`'s `PaginationArgs` is
`limit: number = 10` with `@IsOptional()` and **no** `@Max()`, so the API's own default is 10 and
there is **no server-side maximum at all**.

| Constant | Value | What it is |
|---|---|---|
| `DEFAULT_LIMIT` | 100 | what `limit` resolves to when nobody passed it. `projects:list` fetches one page and stops - it does not loop - so the default is one high page |
| `CLIENT_MAX_LIMIT` | 1000 | an honest **client-side sanity guard** on `--limit`, not a mirror of a server rule. There is no server rule to mirror. Do not "correct" it back to 100 because a doc table says 0-100. The **floor is 1**: the service sends `limit=0` straight to MongoDB, which reads it as no limit, so `--limit 0` would return the whole organization |
| `PICKER_PAGE_SIZE` | 100 | the page the interactive project picker fetches. It is separate from `CLIENT_MAX_LIMIT` on purpose: raising the client cap must never dump 1000 choices into a prompt |
| `MAX_PAGES` | 100 | how many pages a name-to-uid scan will walk before raising `ProjectScanLimitError` |

`PROJECT_SCAN_PAGE_SIZE` and `ENVIRONMENT_SCAN_PAGE_SIZE` (100 each) live beside the `pages()`
each repository builds on `scanPages`, because the page size is that repository's decision and not a
CLI-wide one; the scan-limit error each raises carries its own wording.

**The deployment commands (CL-7170).** `deployments:list`, `:get`, `:create`, `:rollback` and `:cancel`.

- `--deployment` is a 24-hex uid, validated while parsing (`FlagValueError`, exit 2, nothing sent; `LaunchCommand.init`
  rethrows it as a plain `UsageError` so oclif's `Parsing --deployment` prefix never reaches the user), so `get`,
  `rollback` and `cancel` share it. It depends on `--org`, `--project` and `--env`. `get` leaves it optional and
  defaults to the latest deployment; `rollback` and `cancel` declare `picker` on the input (`all`, or `in-flight`
  for `cancel`), which is the only case where the spec's `promptWhen` lets the picker run (`promptForDeployment`,
  `src/deployments/deployment.prompt.ts`), so a terminal gets a list of the environment's newest deployments and
  anything else gets the exit-2 missing-value error. A supplied flag never prompts.
- The service answers HTTP 200 `{ "deployment": null }` for a deployment that is not in the environment, so
  `DeploymentsApi.get` words that as the same 404 `launch.DEPLOYMENT.NOT_FOUND` a missing one gets, and the commands
  report the generic `No deployment with UID "<uid>" found in this environment.`
- Request bodies carry no `environment`; see the guard table. A validation rejection the service sends keyed by
  field reads `<field> is not valid` when its detail is the generic `Bad request`, empty or only a code, and otherwise the
  service's own message; it never reads the code.
- Every table cell is stripped of control characters and line breaks by `renderTable`, and the presenter shows
  only the first line of a commit message, truncated to 72 characters.
- `deployments:cancel` waits for the cancel to take effect (`DeploymentCancel`, `src/deployments/deployment.cancel.ts`).
  After the request it prints `Cancel requested for deployment "<uid>". Waiting for it to stop...` and polls through
  `DeploymentFollower.waitUntilEnded`, with the same timing and 20-minute limit as a deploy, until the deployment is
  `CANCELLED`, then prints the success line. A deployment that ends in any other final state (it finished first)
  exits 1 saying so with that status; a wait that runs out exits 1 with `is still <status> after 20 minutes` and the
  `deployments:get` command; Ctrl-C stops waiting, says the cancel continues on Launch and exits 3, as `rollback` does.
- A status inside a sentence is a plain lowercase word (`is still deploying`, `was canceled`, `was skipped`); the
  tables keep the API's upper-case STATUS.

**The deployment wait/stream loop.** `src/deployments/deployment.watcher.ts` polls a deployment to a
terminal state and is the single place any command waits on one. `POST /projects` creates the
project, its first environment **and** its first deployment, so `projects:create` is its first
consumer; `deployments:create` (CL-7170) and `logs:get` (CL-7171) take the same function.

The eight statuses in `contentfly-management-service`'s `DeploymentStatus` are **data**, held in
`src/deployments/types.ts`, and `classifyStatus` is the only thing that reads them:

| Kind | Statuses | Why |
|---|---|---|
| in-flight | `QUEUED`, `DEPLOYING` | the two the background-jobs service calls `INCOMPLETE_DEPLOYMENT_STATES` |
| success | `LIVE`, `DEPLOYED` | exactly the pair `DeploymentStatusNotifierService`'s `isSuccess` names before it attaches a preview URL — the same question the CLI asks before printing the site URL |
| failure | `ARCHIVED`, `SKIPPED`, `FAILED`, `CANCELLED` | declared, but not a deployment you can visit |
| unknown | anything else | a status the service added after this was written |

**Termination is proved, not assumed.** The loop ends three ways and no fourth: a success or failure
status, an overall deadline (`DEPLOYMENT_WAIT_TIMEOUT_MS`), or an error thrown by the poll, which
propagates. An **unknown** status is treated as in-flight rather than guessed
at, because a status the service adds is far more likely to be a new in-flight state than a new
terminal one, and reporting a healthy deployment as failed is worse than waiting out the deadline.
The deadline is what stops it, and the check is `now() + delay >= deadline` **before** sleeping, so
the loop never sleeps past its own deadline.

Backoff reuses `RetryPolicy.delayFor` - do not introduce a second retry concept. The step is capped
at `DEPLOYMENT_MAX_BACKOFF_STEPS` so a long deployment settles at a fixed poll interval.

While the deployment is in flight the loop prints **only the build logs** - no per-status line and
no heartbeat and no terminal status line: success is shown by `✔ Deployment is live.` (`announceLive`), create's `Deployment URL` line and
summary, failure by `deploymentFailureMessage`, which already names the last status. Between
log batches it shows V1's `Loading deployment logs...` spinner through `cliux.loaderV2`
(`terminalLoader` in `src/core/loader.ts`, which keeps at most one spinner and whose stop is safe to
repeat); the watcher stops it before every line it prints and in a `finally`, so no exit leaves it
spinning. Create hands the watcher `terminalLoader()` only when `outputIsTTY`, and `silentLoader` otherwise, so
redirected output carries **no escape codes and no spinner at all**.
The FileUpload path uses the same loader for V1's `Preparing zip file` and `Starting file upload...`
spinners (in place of a printed `Uploading N files` line), each stopped even when its step throws.

**The build logs stream as V1's did.** Every poll also reads
`GET /projects/:p/environments/:e/deployments/:d/logs/deployment-logs?timestamp=` from
contentfly-logs-service (`DeploymentLogsApi`, on its own `RestApiClient` at `<launchHubUrl>/logs`,
the prefix V1's `logs/graphql` used) and prints each line as V1 did, `YYYY-MM-DD HH:MM:SS.mmm:  message`, without V1's `info:` prefix, with
any colour codes the build server put in the message stripped (`stripVTControlCharacters`) so every line is one
shade, and in green when stdout is a terminal (`styled` in `src/core/style.ts`, plain ANSI codes gated on `outputIsTTY`;
redirected output stays free of escape codes). Once `POST /projects` succeeds, before the config file is
written or anything is watched, create prints the green `✔ Project created successfully.`
(`projectCreatedLine`); a failed create never prints it. On success create then prints `✔ Deployment is live.` (`DeploymentFollower.announceLive`, also
for `deployments:create` and `env:create`, with or without a known url, and only when the final status is LIVE: a DEPLOYED outcome prints just the url line) and, when a url is known, V1's
`Deployment URL: <url>` line - label bold, url blue on a terminal - before the project summary,
waits `SITE_OPEN_DELAY_MS` (six seconds, V1's wait, because a site opened the moment it reports
live can still answer "site not reachable") and opens that url in the browser, terminal or not, as V1
did. The wait goes through the injected `sleep`, so it is awaited and the browser opens before the
command returns.
The first read asks from `DEPLOYMENT_LOGS_FROM` (the epoch) and every later one from
`DEPLOYMENT_LOG_LOOKBACK_MS` (10 s) before the newest parseable timestamp printed: with a `timestamp`
the service returns what came strictly after it in ascending order, and without one it returns the
newest page in **descending** order, so never let the cursor drop the query. The look-back exists
because logs become searchable **out of timestamp order** (the logs background-jobs service batches
its bulk writes every 2 s, and the `deployment-logs` index has two shards that refresh on their own),
so a cursor at the newest line skips an older line indexed after it (CL-8805). `LogTail` remembers each
line it printed by timestamp, stage and message with a repeat count, so a re-read prints nothing twice
and identical lines in one millisecond still all print. The logs are auxiliary: a
failed read prints nothing, is retried from the same cursor on the next poll, and never changes the
outcome - the status poll alone decides that.

**The terminal poll drains the logs.** A poll that sees a terminal status does not read the logs once: it keeps
reading from the advancing `tail.since()` until `tail.fresh` returns nothing new, at most `MAX_PAGES` reads, so a
build that wrote more than one page after the last in-flight poll is never cut short. An in-flight poll still makes
exactly one read. A read that fails mid-drain prints nothing, ends the drain and never changes the
outcome. After the drain the watcher **lets the logs settle**: a deployment turns LIVE before its last
lines are searchable (the agent logs `Build and hosting completed.` after it starts the job that marks
the site live), so it makes `logSettleMs / pollDelayMs` more reads (`DEPLOYMENT_LOG_SETTLE_MS` 10 s /
2 s = 5), sleeping the poll delay before each, a failed one simply followed by the next. It settles only
when the watch saw the deployment in flight or its `updatedAt` is within `logSettleMs`, so `logs:get` on a
long-finished deployment returns at once; `waitUntilLive` reads no logs and passes `logSettleMs: 0`.
`logSettleMs` is optional on `WatchTiming` and absent means no settling, so a test timing without it
keeps its old read count. `stop` (an `AbortSignal` on `DeploymentWatchDeps`, `DeploymentFollower.watch(scope, stop)`) ends the wait
with `stop.reason` wherever it is noticed: before a poll, after one, during the drain, and at the sleep - a signal
already aborted when the loop would sleep ends it at once rather than sleeping the full delay, and the default
`sleep` takes the signal as its second argument and clears its timer on abort, so no timer outlives an interrupt.
`onInterrupt(listener)` in `src/core/interruptible-ux.ts` is the one way to hear Ctrl-C around such a wait; like
`cancelOnInterrupt` it detaches in a microtask after the signal, so it is still attached while `signal-exit` looks.

`logs:get` ends on the deployment's final status: a live deployment prints `Deployment #N is live.` and exits 0,
while FAILED, CANCELLED and SKIPPED are thrown as `error: Deployment #N failed.`, `was canceled.` or `was skipped.`
and exit 1 (`deploymentStatusLine`, `deploymentEndedUnsuccessfully`); any other final status (an archived one) is
printed in plain words and exits 0.

**The live stream is not the watcher.** `logs:get --type live` reads server-sent events, so it sits beside the
polling loop: `EventStreamClient` (`src/transport/event-stream.ts`) is a `node:http`/`node:https` GET (nock can
intercept it; it goes through `proxyRouteFor`) sending `Accept: text/event-stream` - without it the logs service cuts the
request after 14 s. It has an idle timeout (`EVENT_STREAM_IDLE_TIMEOUT_MS`, 30 s) that any received bytes, heartbeats
included, reset, instead of the 60 s request timeout. A 2xx is open; anything else is parsed with `refusalError`
and never retried, except that one 401 (and only a 401) gets one `auth.refresh()` and one more request. `LiveLogFollower`
(`src/logs/live-log.follower.ts`) treats a clean end of stream and a retryable `LaunchNetworkError` as a drop and
reconnects after `RetryPolicy.delayFor(n)`; `DEPLOYMENT_MAX_POLL_ERRORS` consecutive drops end it with a
`LaunchNetworkError`, and a connection that delivered any frame starts the count again. `event: session-ended` is the
server's own 5-minute cap: it exits 0 and is never followed by a reconnect. Ctrl-C aborts the same `AbortSignal` the
sleep and the socket listen to, exit 3. The header builder, `buildRequestHeaders` in `rest-client.ts`, is the only place
`X-CS-CLI`, `x-cs-api-version`, the auth headers and the org/project scope headers are assembled.

**Server logs are a cursor walk.** `logs:get --type server` reads `GET …/logs/server-logs` oldest-first
(`sortDirection=asc`) through `ServerLogsApi.pages`, which follows `pageInfo.newestCursor` with the same window,
`--search` and `--cursor` and prints each page as it arrives, so a window is never held in memory. `nextCursorOf`
is the one rule for "this page leads to another": `hasNewer` true, a non-empty page and a non-blank cursor. The walk
also ends after `MAX_PAGES` pages, and a logs service without `pageInfo` (before CL-7180) ends it after one. `--search` and `--cursor` are not
refused on such a service: the CLI is released only once CL-7180 is live in every region. When the
last page still leads on, at the cap or on Ctrl-C (exit 3, after the page in hand is printed), the command prints a
`To resume, run:` command whose `--since`/`--until` are the **absolute** window of the run: re-resolving a relative
`--since` on resume would move the start past the cursor and silently skip the logs between. The cursor is opaque;
the CLI prints it single-quoted and never parses it, and the server's `INVALID_CURSOR` is the only check on it.

**Writing a test for it: the fake clock must advance.** `now()` and `sleep()` are injected and both
are required, not optional with defaults. A fake `now: () => 0` with a `sleep` that does nothing
makes the deadline unreachable and the suite **hangs** rather than failing - the same failure mode
as the `loadDataURL` rule below. Have `sleep` advance the same counter `now` reads.

**`projects:create`.** The command is thin; `ProjectCreator` in `src/projects/project.create.ts` is
the domain service. It runs the steps in order and owns what is about the project itself - the
linked-folder refusal, the type, the name and its rename retries, the request, `.cs-launch.json` -
and hands the rest to three collaborators: `ProjectSource` in `project.source.ts` (the GitHub
connection, repository and branch, or the zip and its upload through `FolderUploader` in
`src/uploads/`), `EnvironmentBuilder` in `src/environments/environment.builder.ts` (framework,
commands, output directory, response mode, Contentstack Authentication) and
`FirstDeploymentFollower` in `project.follow.ts` (waiting for the first environment and deployment
to appear and wording a failure with the project's rerun flags; the watch, its log, the site URL
and opening it are `DeploymentFollower` in `src/deployments/deployment.follower.ts`). A value create
needs and may ask for goes through `needInput` in `project.inputs.ts`: the flag when supplied, a
refusal off a terminal, the prompt otherwise. The
prompts themselves come from `src/core/prompt.ts` (text, choice, cancel) and `src/git/git.prompt.ts`
(branch picker), adapters that render choices and nothing more.

Interactive order is pinned by a test against the order a real `csdx launch` run prompts in: type ->
organization -> (FileUpload only: zip + upload) -> project name -> environment name -> (GitHub only:
namespace -> repository -> branch) -> framework -> build command -> output directory -> response mode
-> Contentstack Authentication (defaults to `enable`, as the UI's toggle does).
FileUpload zips and uploads straight after the organization, as V1 did, so a folder that cannot be
archived or uploaded fails before the user answers anything else, and the framework detection that
needs the upload uid is ready by the framework prompt. An archive over `MAX_UPLOAD_BYTES` (100 MB, the cap
management-service's signed upload URL enforces as `MAX_FILE_SIZE_BYTES`) is refused with exit 2 by
`refuseOversizedArchive` before the upload URL is even requested; the storage provider's own
rejection stays as the fallback should the server limit ever drop below the CLI's copy. Type and organization are
resolution-spec prompts, because both are always asked and every command that declares `org` needs
its picker. The rest are **not**, because which of them run depends on `--type`, and the resolution
engine has no conditional dependency. Build command and server command are optional: an empty answer
at either means none, and the field is left out of the body. What the specs do own is `normalize`, so a value from config is validated
exactly like one from argv.

The framework gate is the declarative rule `onlyWithValueOf('server-cmd', 'framework', ...)`,
exported as `serverCommandFrameworkGate` and declared in `static rules`. (`--branch` and `--auto-deploy`
on a FileUpload create are not a rule: create warns about each one with `repositoryOnlyFlagLine` and ignores
it; `--namespace` and `--repo` no longer exist, the repository comes from the local clone.) A rule judges its gate only when the
user supplied the gate: with `--framework` on argv, a bad pairing costs exit 2 and nothing on the
wire. When the framework is prompted or detected later, `EnvironmentBuilder` in
`src/environments/environment.builder.ts` applies the same check
(`requireValueOf`) once it knows the framework, still before `POST /projects`.

**Without a terminal, create uses what it can infer.** The framework is the detected one (exit 2 naming
`--framework` when nothing was detected); the build and server commands are the detected ones, or none;
the output directory is the detected one, or the framework's V1 default (`OUTPUT_DIRECTORY_BY_FRAMEWORK`:
`./.next` for NEXTJS, `./build` for CRA and REMIX, and so on); the response mode is `buffered`. Each
inferred value is printed with the flag that overrides it. Contentstack Authentication is the one
exception: with no `--cs-auth` the field is left out of the body and the service's default applies. On a terminal the same values are the
prompt defaults. Type, project name and environment name have nothing to infer and stay required.
The environment name prompt does carry V1's `Default` as its initial value, so enter alone answers it -
an empty answer is a cancel, and a required field whose prompt offers nothing cannot be answered that way.
The project name prompt carries V1's suggestion the same way: the cloned repository's name for GitHub (the
part after the owner, read from the local clone, so it costs no request) and the data dir's folder name for
FileUpload. The rename prompt after a taken name offers it again. It stays a prompt default only - without a
terminal `--name` is still required, because a project name is not something to settle by guessing.

**The local clone is found the way git finds it.** `detectGitHubRepository` (`src/git/local-repository.ts`)
starts at `--data-dir` (the working directory by default) and walks up to the first folder holding a
`.git`, so a monorepo app folder such as `apps/web` finds the repository above it. When that `.git` is a
**file**, its `gitdir:` line names the real git directory, resolved against the folder holding the file
(a submodule writes a relative path); a worktree's git directory also has a `commondir`, and the remotes
are read from the repository it names while `HEAD` - which branch, so which tracked remote - comes from the
worktree's own directory. The nearest `.git` decides: a broken one finds nothing rather than looking further
up. It reads files only, never runs the `git` program; `url.insteadOf` rewrites and `[include]` files are not
followed. Create prints `Using the GitHub repository <owner/repo> from <top folder>.`, the folder cyan when
stdout is a terminal, so a repository found above the data dir is visible before anything is created. The
`.cs-launch.json` is still written to `--data-dir`, not to the repository's top folder, and Launch builds the
repository root either way - finding the clone from `apps/web` does not make Launch build `apps/web`.

**A missing GitHub connection names the page that fixes it.** `GET /git-repositories` answers
`No user connection found` when the organization has no GitHub connection, which is not a fact about the
local clone, so create does not report it with the "not available to this organization's connected GitHub
account" wording. `isMissingGitConnection` (`src/git/git.errors.ts`) recognises it by code **or** by that
message - the service raises a bare `NotFoundException`, so there is no code to rely on - and create
prints V1's three lines through `gitConnectionLines` (`src/git/git.presenter.ts`): the problem in red under
an `error:` label, the way out in green under an `info:` one, and the connected-accounts URL green on a
line of its own so it can be copied whole. Those are the colours V1 inherited from winston, and they are
gated on `outputIsTTY` like every other drawn thing. As V1 did, create then opens that URL.

**The connection is checked before anything is asked.** V1 looked up the user's GitHub connections right
after the project type and printed `info: GitHub connection identified!` in green; V2 ends that line with a
period. A GitHub create does the same through `GET /git-namespaces`, the REST form of V1's `userConnections` query: one GitHub namespace
with a name is a connection, and it prints that line (`gitConnectionIdentifiedLine`). No such namespace, or
a missing-connection rejection, takes the three-line path above before the project name is asked for, so a
missing connection never costs a round of prompts. Any other refusal is **not** fatal: the endpoint also
asks every external git provider of the organization and fails whole when one of them does, so a broken
Bitbucket or GitLab connection says nothing about GitHub. Create then carries on without the line and the
GitHub-only `GET /git-repositories` decides, as it did before the check; only a failure that is not an API
answer (an expired session, say) stops it. The endpoint is organization-scoped, so the line comes
after the organization is chosen, one step later than V1 printed it. A FileUpload create never looks.

The URL is **per region**, never a constant: `resolveLaunchAppUrl` takes the region's `uiHost` -
cli-utilities sets it from the region's `endpoints.application` - and falls back to V1's rule of reading
the cma host as an app host (`api` -> `app`, a trailing `.io` -> `.com`) only for a region that predates
that field. With no region to derive one from, the problem is still reported and simply no URL is named.
Opening a browser never fails a command - `openInBrowser` catches both a rejection and a throw and answers `false`, because a
headless box still has to read the message. `site:open` and the deploy follower (`announceLive`) then print
`warn: Could not open a browser. Open this URL: <url>`; success prints nothing more. `open` resolves as soon as the launcher spawns, so it can still report success for a launcher that fails afterwards. Before calling it, `openInBrowser` answers `false` for a Linux process that shows no way to reach a browser: no `DISPLAY`, no `WAYLAND_DISPLAY` and no `BROWSER` (an empty value counts as unset), and no WSL. It treats a WSL kernel (`WSL_DISTRO_NAME` or a `microsoft` release) as WSL only outside a container (`/.dockerenv`, `/run/.containerenv`) and outside an SSH session (`SSH_CONNECTION`, `SSH_CLIENT`, `SSH_TTY`); these are the CLI's own checks, not a copy of `open`'s. The host is injected (`BrowserHost`) so tests drive it. `site:open` prints only the warning, not the opening line, when the open fails.

An error that has already drawn itself this way sets `reported` on `LaunchError`, and `LaunchCommand.catch`
exits on its code instead of calling `this.error`, so oclif does not print a fourth line restating what the
first one said. Everything else stays the ordinary one-line error.

**A folder already linked to a project is refused up front.** If the `.cs-launch.json` create would
record into already names a project, create exits 2 before uploading or posting anything, naming that
project and `--config`.

**Deployment failure is a partial success, and the wording says so.** The project and environment are
real and are **not** rolled back. Everything after `POST /projects` - finding the first environment,
finding its first deployment, and the wait itself - goes through the same wording when it fails, so a
502 from a lookup still tells the user what exists. `firstDeploymentFailureMessage` is the one builder:
it names the deployment and its status, says what was created (when something was) and ends with one
command - `logs:get` for a failed deployment, `deployments:get` for a wait that ran out or could not be
followed, `deployments:list` when no deployment was found - with its scope already filled in. It exits
**1**, not 2: nothing about the invocation was wrong.

**The FileUpload archive.** `src/uploads/upload.archive.ts` owns the exclusion list (`UPLOAD_EXCLUDED_NAMES`,
the CL-9562 blocked list shared with the V1 line, CL-9617) and applies it at **every** depth, to the relative path
of each entry. An entry is an exact name (`node_modules`, `.env`), a glob matching one segment (`.env.*`, `.*.swp`,
`.pnp.*`, `*.tfstate`), or a multi-segment path matching consecutive segments (`.yarn/cache`, `.config/gcloud`,
`.docker/config.json`); `*` stays inside one segment, matching is case-sensitive and a segment that only contains a
blocked name (`venv-setup/`, `environment.html`, `.envrc`) is kept. `ROOT_ONLY_EXCLUDED_NAMES` (`logs`, `*.zip`) match
only at the root: `logs` is the folder V1 wrote its log files to, which the archive still leaves out, while a nested
`logs/` is source such as a Next.js route, and a nested `.zip` is kept. `.cs-launch.json` is on the list. The package-manager
config the deployment agent's install reads (`.npmrc`, `.yarnrc`, `.yarnrc.yml`, `bunfig.toml`, `.pnpmfile.cjs`) and
`.gitignore` are never on it, and neither are the root `launch.json` and `functions/`; `.env` and every `.env.*` are, so a
value a build reads from one has to be a Launch environment variable. `archiveDirectory` returns the left-out entries as
`excluded` (a left-out folder is one entry, sorted by code unit, never its files), and `tokenWarnings`: the sorted paths
of the `.npmrc` and `.yarnrc.yml` files that will be zipped and assign `_authToken`, `_auth`, `_password`,
`npmAuthToken` or `npmAuthIdent` a non-empty value that is not an environment reference: a value with no `${`, or one whose
`${NAME:-literal}` / `${NAME-literal}` form carries a literal fallback, counts. A comment line, a trailing `# comment`, and an
empty value (`''`, `""`, `~` or `null`) do not; the archive reads the file and never returns, prints or logs the token. `FolderUploader` prints
`Leaving out <N> blocked path(s): <top-level paths>` (`excludedPathLines`, each first segment once, sorted), then the
skipped-link lines, then `Warning: <path> holds a literal token ...` per file (`tokenWarningLines`), all after
`Preparing zip file...` and before the size refusal, so a refused archive still says what it left out. The README section
`What a file upload leaves out of the zip` lists every entry, and `test/guards/upload-exclusions-documented.test.ts` fails
naming any entry the README misses. Each file keeps its permissions, so an executable script stays
executable. It also leaves out the file `--config` named when
that file lives inside the data dir, compared after path resolution, so a config kept under another
name is not deployed with the site, and it compares that path (the file's own location and its real
target) and every link target by real path (`realpathSync.native`, so case and short-name differences
are canonicalised), so a `--data-dir` reached through a link, or a `--config` file that is itself a link,
still leaves it out. It follows a symbolic link that points inside
the project folder (the real root is resolved once and "inside" is `path.relative`, never `startsWith`),
as V1 did: a file link is uploaded under the link's path with the target's content and permissions, and
a folder link is walked, so the files behind it are uploaded under the link path as well as their real
path. The exclusions then judge the link's target too, every segment of it relative to the real root
(`.git/config`, `node_modules/x/y`, a root-level `logs/…` or `*.zip`), so a link cannot carry a secret
such as `.env` into the upload; a link whose own name is excluded is left out as any entry is. A link is
skipped, and create prints one line per reason with the links it names, when it points `outside` the
project folder, forms a `loop` (its target is a folder on the path being walked, the project folder
itself included, or two links that point at each other) or is `broken` (its target is missing or cannot be resolved for any other reason: a link never aborts the
upload). Loops are
judged on the current descent only, so two links to the same folder are both uploaded. A `--data-dir`
that is itself a link to a folder works. A path that is not a directory, and a directory that is empty once the exclusions apply,
are both `UsageError` naming `--data-dir` - uploading an empty or wrong archive silently is worse
than refusing. `src/uploads/upload.transfer.ts` splits into `prepareUpload` (pure: raw body, or
multipart when the signed URL carries form fields) and `uploadArchive` (the socket). A blank
`Content-Type` supplied by the presign is absent, as blank values are everywhere else, so the zip
content type is sent; anything outside 200-299, a 3xx redirect included, is an `UploadFailedError`,
and so is a socket that sends and receives nothing for `UPLOAD_IDLE_TIMEOUT_MS` (120 s) - an idle limit,
not a total one, so a large archive that is still moving is never cut off.
It uses `node:http`/`node:https` rather than `fetch` so `nock` can intercept it - nock 13 does not see
undici's `fetch`.

**Environment variables and argv.** On create, `environmentVariables` comes only from `variablesForCreate`, called last by
`EnvironmentBuilder`, so the sources are the explicit `--var`, `--dotenv` and `--from-stack` inputs and the prompt
checklist and nothing else; the create summary says `ready to set` because the environment does not exist yet. **No secret may reach argv** (FR30, G16).

**Cross-flag rules.** A rule that is pure flag-versus-flag and evaluable from argv alone belongs in
oclif's native `exclusive` / `relationships` on the flag definition, where it also shows in `--help` -
and a simple range does too: `limit` and `skip` carry oclif's own `min`/`max` rather than being
checked later. A shared rule that must read a *resolved* value (one that config, a prompt or a default may
have supplied) belongs in `src/core/rules.ts` - there are four: `atMostOneOf` (used by `cache:purge`), `exactlyOneOf` and `atLeastOneOf` (no consumer yet;
see "Built ahead of use" below) and `onlyWithValueOf` (used by `projects:create`, `env:create` and `env:update` through
`serverCommandFrameworkGate`). Rules that belong to one domain live with it instead - `onlyWithServer` in
`src/logs/logs.inputs.ts`, `aliasRequiresFromStack` in `src/variables/variable.rules.ts`. All are declared as a `static rules = [...]` array on the command. `resolveInputs` evaluates them after resolution,
and a failing rule is a usage error (exit 2).

A rule asks what the **user supplied**, never what a default filled in. `resolveInputs` hands each rule
the resolved values and, beside them, the source of every present value (`flag`, `config`, `prompt` or
`default`). An input counts as supplied only when its source is not `default`, its value is not absent
by the resolver's own `isAbsent` (in `src/core/values.ts`, shared by both), and it is not `false`.
Without that, `skip`'s default of 0 made `exactlyOneOf('limit', 'skip')` reject `--limit 10` alone. `onlyWithValueOf`
applies the same test to its gate: a defaulted gate is skipped (`src/core/rules.ts`, since `17bef75`).
A gate the command never declared is an `InputDependencyError`, so a forgotten input cannot make the rule
silently pass.
`onlyWithServer` (`src/logs/logs.inputs.ts`) deliberately differs - it reads a defaulted `log-type`, so
`--since` with the default deployment type is refused. Write the next rule when a command needs it; a rule
kept alive only by its own test proves nothing.

**Built ahead of use.** Four pieces of production code have no caller yet, on purpose, each held
for a named ticket whose shape it already fits. Nothing else in `src` is uncalled; add to this list
rather than leave an orphan unexplained.

| Code | Held for | Why its API fits |
|---|---|---|
| `DeploymentsApi.list` | CL-7170 (`deployments:*`) | a `DeploymentScope` plus paging -> `DeploymentsPage` |
| `exactlyOneOf` | the next command that requires one of several flags and cannot prompt for it - `cache:purge` now uses `atMostOneOf` because it asks on a terminal | "exactly one of these flags", judging what the user supplied; `oneOfMessage` is shared with `atMostOneOf` and `cache:purge`'s no-terminal refusal |
| `atLeastOneOf` | no ticket yet - its caller, `projects:update`, now prompts for missing fields instead | "at least one of these flags" for the next command that must not prompt - and it judges what the user supplied, not defaults |
| `loadLaunchJson` (`src/functions/edge/launch-json.ts`) | CL-9540 (apply launch.json redirects and rewrites before the local edge function) | `loadLaunchJson(dataDir)` returns `{ redirects, rewrites }` or throws one `LaunchJsonError`, which is what serve needs before it routes a request |

`createEdgeLauncher` and `createEdgeRouter` (`src/functions/edge/edge-router.ts`) must stay self-contained. `edgeLauncherSource` and
`edgeRouterSource` write `createEdgeLauncher.toString()` and `createEdgeRouter.toString()` into a worker module, so anything the function uses that is not declared inside it is a free variable there and a `ReferenceError` in
workerd: no imports, no module-level constants or helpers, and no syntax that makes `tsc` emit a helper (`tslib` is not in
the worker), such as object rest, `for await` or an async generator. `edge-launcher.test.ts` runs the generated module in a
child `node`, and `test/integration/compiled-edge-launcher.test.ts` does the same with the commonjs output `tsc` emits.

**Redaction.** `src/core/redact.ts` has `REDACTED`, `redactedColumn` and `withoutValues`.
`variable.presenter.ts` renders a variable's value through `redactedColumn`, so a table never prints it.
`withoutValues(text, values)` masks every value in a text in its raw, trimmed, JSON-escaped and
URL-encoded forms, longest form first; a form shorter than `MASK_ANYWHERE_MIN_LENGTH` (6) characters
matches whole tokens only (letters, digits and underscore are word characters), so a short secret does not
mask the digits and words around it. `asRedactedFailure` (`environment.errors.ts`) runs it
over a failure before `EnvironmentsApi.create` and `ProjectsApi.create` rethrow it: it keeps the error's
class, name, redacted stack and redacted cause. A `LaunchApiError` is rebuilt with its entries redacted
(its `rawErrors` become those redacted entries) and carries the original's redacted stack, so the printed
frames are the original's, not `asRedactedFailure`'s. Every other own field is dropped, as is a cause that is
neither text nor an `Error`; a `LaunchError` that is not an API or network failure passes through unchanged. Confirmation
text is not covered: nothing stops a command from interpolating a value straight into `this.confirm(...)`,
so a command handling variable values must redact them itself before they reach `confirm()`.

**The environment commands (CL-7168).** `launch:env:list`, `:get`, `:create`, `:update` and
`:delete` - `launch:env:*` by product decision, not the `launch:environments:*` the Commands Details
page shows; `launch:environments` stays a retired V1 name pointing at `launch:env:list`.

- `--env <name-or-uid>` depends on `--org` and `--project` and is never read from `.cs-launch.json`.
  From argv a 24-hex value is a uid and anything else is matched exactly and case-sensitively by
  `EnvironmentResolver` over `EnvironmentsApi.pages` (exit 2 on no match, `EnvironmentScanLimitError`
  past `MAX_PAGES`); a picker answer is already a uid. The picker is a plain `list`, not a search list.
  CL-7169 to CL-7172 reuse it; do not build a second one.
- `env:get`'s PROJECT row shows the project the command resolved, never the response's `project`
  field: the service declares it `project: Types.ObjectId` with `@Expose()` and no transform
  (`environments.rest.dto.ts:96`), and class-transformer answers with a freshly generated ObjectId on
  every call. Found by the live harness on dev11.
- `env:get` shows a FIELD | VALUE table; `VARIABLES` is a **count**, never a key or a value, and
  password protection shows only enabled/disabled. The response mode cannot be shown: the API does
  not return `isStreamingEnabled`.
- `env:delete` mirrors `projects:delete`: GET first, then the confirm gate, then a bodyless DELETE.
- `env:update` with no updatable flag asks on a terminal: a checklist of the settings
  (`askChoices`, a checkbox prompt in `src/core/prompt.ts`; Branch and Auto deploy are left off for
  FileUpload), then only the ticked ones, each offering the current value, keeping only what changed
  (`promptForEnvironmentUpdate` in `environment.update.prompt.ts`). The response mode is always sent
  when ticked, because the API never reports it. Nothing changed prints the yellow "Environment not
  updated. No changes were entered." and exits 0. Without a terminal it is exit 2 naming every flag -
  the API would answer `{}` with 200 and change nothing. Disabling cache priming or password protection is confirm-gated.
  `--password` (`-p`) takes no value, so a password never reaches argv: on a terminal the password is
  asked through `askSecret` (a masked prompt in `src/core/prompt.ts`); without one, `-p` reads it from
  standard input (`readPipedInput`, `src/core/piped-input.ts`; one trailing newline dropped, an empty one
  refused): `printf '%s' "$PASSWORD" | csdx launch:env:update ... --password-protection enable -u admin -p`.
  Without a terminal, enabling needs both `-u` and `-p`, checked before any request. `--username` and
  `--password` are refused without `--password-protection enable`. A taken name comes back from the
  update endpoint as a 409 whose body carries the code as its *message* and no `code` field
  (`environment.controller.ts:801`), so `EnvironmentsApi.update` rewords a 409 whose code *or message*
  is `launch.ENVIRONMENT.DUPLICATE_NAME`; any other 409 keeps the API's wording.
- `--branch` and `--auto-deploy` on a FileUpload project are warned about and dropped, never refused,
  in `projects:create`, `env:create` and `env:update` alike: one warning line and one flag list
  (`repositoryOnlyFlagLine`, `REPOSITORY_ONLY_FLAGS`, `withoutRepositoryFlags` in
  `environments/environment.rules.ts`). An `env:update` left with nothing else says nothing changed.
- `env:create` follows `projects:create`: the FileUpload warnings come before any upload or prompt,
  the order is (upload) -> name -> (branch) -> framework -> build -> output -> server -> response mode
  -> Contentstack Authentication, the green "Environment created successfully." prints as soon as the
  POST succeeds, and every later failure is a partial success (exit 1) naming the environment. A 404
  from framework detection means nothing was detected: both endpoints throw a bare
  `NotFoundException` whenever detection fails.

**Value helpers.** `src/core/values.ts` holds `withinLength` and `oneOf`, the two checks a
resolution spec's `normalize` reaches for. `oneOf` is case- and whitespace-insensitive and returns
the **canonical** option, which is what makes a doc label map cleanly onto a service enum. Both
resources use it rather than each writing their own.

**One copy of a shared helper.** A predicate or a wording rule that two resources need lives in the
layer they both import, never copied beside each one. `isRecord` and `asSentence` - trim a
reason and give it a full stop, so a reason can be sewn into a longer message - are in
`src/core/values.ts`, beside `isAbsent` and `messageOf`. Both had two identical copies, which is
the state just before they drift: one gets a fix and the other keeps punctuating a reason its own
way, so the same failure reads differently from one command to the next.

**Doc labels are not service enum values.** The Commands Details page is the user-facing contract and
the management service is the wire contract, and for two flags they differ:

| Flag | What a user types (doc) | What the API receives (service) | Where |
|---|---|---|---|
| `--type` | `GitHub` \| `FileUpload` | `GITPROVIDER` \| `FILEUPLOAD` | `PROJECT_TYPE_BY_CHOICE` |
| `--framework` | `Gatsby`, `NextJs`, `CRA`, `CSR`, `Analog`, `Angular`, `Nuxt`, `Astro`, `VueJs`, `Remix`, `Other` | `GATSBY`, `NEXTJS`, `CRA`, `CSR`, `ANALOG`, `ANGULAR`, `NUXT`, `ASTRO`, `VUEJS`, `REMIX`, `OTHER` | `FRAMEWORK_PRESET_BY_LABEL` |

`GitHub -> GITPROVIDER` is a **rename**, not a case change, and `NextJs -> NEXTJS` does not survive a
naive `toUpperCase()` round trip in reverse. Both are explicit tables.
Every framework is one row of `FRAMEWORKS` in `src/environments/frameworks.ts` - label, preset,
default output directory and whether it takes `--server-cmd`, each written out - and
`FRAMEWORK_CHOICES`, `FRAMEWORK_PRESETS`, `FRAMEWORK_PRESET_BY_LABEL`, `OUTPUT_DIRECTORY_BY_FRAMEWORK`
and `SERVER_COMMAND_FRAMEWORKS` are built from it. Because those lists come from the same rows, a
test comparing one with another proves nothing: `frameworks.test.ts` pins every row to the preset
the service accepts and the values the V1 CLI used, written out a second time. Adding a framework is
one row in the table and one in that test.

**Flag names are the short forms the code ships.** `--org`, `--env`, `--env-name`, `--build-cmd`,
`--server-cmd`, `--output-dir` and `--res-mode`, with no long-form aliases. The Commands Details page
(Confluence) still shows long forms in places (`--organization`, `--environment`) and is not edited
from here: each story ticket records its own differences from the page in a "Read first - skeleton
alignment" section, and the code outranks the page. `--env-name` is the environment created alongside
a project; `--name` stays the project name.

**Consumers still on V1.** The deployment agent (`contentfly-deployment-agent`) starts Azure and GCP
functions with `npx launch launch:functions` from a vendored `cli-launch@1.6.0` tarball
(`internal/cloudfunctionops/local-packages/`, `SERVER_COMMAND` in
`internal/cloudfunctionops/constants.go`). In 2.x `launch:functions` is a retired name that exits 2,
and the agent would then wait forever for a port that never opens. Never replace that tarball with a
2.x build without changing `SERVER_COMMAND` to `launch:functions:serve --host 0.0.0.0` (or `--host ::`
for dual-stack) in the same change: 2.x serve listens on loopback only by default (CL-9712), so a container
behind Cloud Run or Container Apps ingress, which reaches it on the container's own address, would never
get an answer and the agent would wait forever for a port it cannot reach. The same applies to any
customer `package.json` script that runs `launch:functions`: it is a release-note line for 2.0 (with
`--host 0.0.0.0` where the function must be reachable from outside the machine), and the umbrella
`@contentstack/cli` must keep pinning `cli-launch@^1` until 2.0 is GA.
Moving Azure and GCP to 2.x also changes how their functions answer: 2.x serve ends a response the
handler leaves open as AWS does (CL-8970), so a handler that answers from a callback after it
returned, which those clouds deliver today, gets an empty response instead. Say so in the agent's
release notes, together with the new `--host` requirement.

**`this.dataDir`.** `LaunchCommand` already computed the data directory to find `.cs-launch.json`;
it now exposes it, because `projects:create` has to zip that same directory and `--data-dir` is a
base flag rather than a declared input, so `this.resolved` does not carry it. Read `this.dataDir`,
never `process.cwd()` and never `this.flags['data-dir']`.

Required-ness is declared in `inputs`, never as an oclif `required: true` flag: oclif's parse-time
enforcement would fire before config or a prompt has had a chance to supply the value, so
required-ness is enforced after the resolution chain runs instead. A command must read
`this.resolved`, never `this.flags` - reading `this.flags` bypasses the resolution chain
(config file, prompt, default) entirely and returns only what was passed on argv.

## The cloud-function data URL loader

`src/functions/load-data-url.ts` loads a built cloud function from a `data:` URL, and it
goes through `new Function('u', 'return import(u)')` instead of a plain `import(dataURL)`. That
indirection is load-bearing, not a style choice.

`tsconfig.json` sets `"module": "commonjs"`, so `tsc` rewrites a literal dynamic `import()` into
`Promise.resolve(...).then(s => __importStar(require(s)))`, and `require()` cannot load a `data:`
URL — the compiled CLI then fails with `MODULE_NOT_FOUND` on every `launch:functions` invocation
while the TypeScript sources and the unit tests stay green. `tsc` does not look inside a `Function`
constructor string, so the dynamic import survives compilation.

The repo used to carry `scripts/patch-load-data-url-file.js`, a post-`tsc` rollup step that
re-emitted the file as ESM, plus the `@rollup/plugin-typescript` dependency it needed. Both are
gone; do not reintroduce them, and do not "simplify" the loader back to a bare `import()`.

`test/integration/compiled-load-data-url.test.ts` guards this: it compiles the loader with the
project's own `compilerOptions` and runs the emitted CommonJS in a child `node` process against a
real `data:` URL. It has to be a child process, because jest's own VM cannot service a native
dynamic import even with `--experimental-vm-modules`: the flag lets the suite run, but a compiled
`require()` regression would still have to be caught outside it.

## Commits

Use Conventional Commits — `feat(scope): subject`, `fix(scope): subject`, `test:`, `docs:`,
`chore:`, `refactor:`. Do not prefix a commit subject with a ticket id; reference the ticket in
the pull request instead.

## What does not belong in this repository

This repo holds the CLI and nothing else. Never commit AI tooling or process scaffolding here —
agent prompts, per-epic or per-ticket instructions, workflow runbooks, planning or hand-off
documents, or generated analysis. Those live in the developer workspace, outside this repo.

`AGENTS.md` and `README.md` are the exception: repo-scoped guidance that a contributor reads to
work on this codebase belongs here. A document written to drive an assistant through a ticket
does not.
