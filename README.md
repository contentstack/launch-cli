# @contentstack/cli-launch

Contentstack's CLI plugin for [Contentstack Launch](https://www.contentstack.com/docs/launch). Create and manage Launch projects, environments, deployments, logs, environment variables and the CDN cache from the terminal. For the full guide, see [CLI for Launch](https://www.contentstack.com/docs/headless-cms/cli-for-launch).

[![License](https://img.shields.io/npm/l/@contentstack/cli-launch)](https://github.com/contentstack/launch-cli/blob/main/LICENSE)
[![npm](https://img.shields.io/npm/v/@contentstack/cli-launch)](https://www.npmjs.com/package/@contentstack/cli-launch)

<!-- toc -->
* [@contentstack/cli-launch](#contentstackcli-launch)
* [Requirements](#requirements)
* [Installation](#installation)
* [Upgrading from V1](#upgrading-from-v1)
* [Commands](#commands)
* [What a file upload leaves out of the zip](#what-a-file-upload-leaves-out-of-the-zip)
* [Development](#development)
* [Tests](#tests)
* [License](#license)
<!-- tocstop -->

# Requirements

- Node.js 22 or later
- Contentstack CLI (csdx) 2.x: `npm install -g @contentstack/cli`

# Installation

```sh-session
$ csdx plugins:install @contentstack/cli-launch@beta
$ csdx config:set:region
$ csdx auth:login
$ csdx launch --help
```

To update the plugin later, run `csdx plugins:update`.

# Upgrading from V1

Version 2 replaces the V1 commands with one `launch:<resource>:<verb>` command per task. A V1 command such as
`csdx launch` or `csdx launch:open` stops with exit code 2 and names the V2 command to use instead.

V1 remains available as `@contentstack/cli-launch@1` (`csdx plugins:install @contentstack/cli-launch@1`). Its
guide is [CLI for Launch V1](https://www.contentstack.com/docs/headless-cms/cli-for-launch/v1).

# Commands

<!-- commands -->
* [`csdx help [COMMAND]`](#csdx-help-command)
* [`csdx launch:cache:purge`](#csdx-launchcachepurge)
* [`csdx launch:deployments:cancel`](#csdx-launchdeploymentscancel)
* [`csdx launch:deployments:create`](#csdx-launchdeploymentscreate)
* [`csdx launch:deployments:get`](#csdx-launchdeploymentsget)
* [`csdx launch:deployments:list`](#csdx-launchdeploymentslist)
* [`csdx launch:deployments:rollback`](#csdx-launchdeploymentsrollback)
* [`csdx launch:env:create`](#csdx-launchenvcreate)
* [`csdx launch:env:delete`](#csdx-launchenvdelete)
* [`csdx launch:env:get`](#csdx-launchenvget)
* [`csdx launch:env:list`](#csdx-launchenvlist)
* [`csdx launch:env:update`](#csdx-launchenvupdate)
* [`csdx launch:functions:serve`](#csdx-launchfunctionsserve)
* [`csdx launch:logs:get`](#csdx-launchlogsget)
* [`csdx launch:projects:create`](#csdx-launchprojectscreate)
* [`csdx launch:projects:delete`](#csdx-launchprojectsdelete)
* [`csdx launch:projects:get`](#csdx-launchprojectsget)
* [`csdx launch:projects:list`](#csdx-launchprojectslist)
* [`csdx launch:projects:update`](#csdx-launchprojectsupdate)
* [`csdx launch:site:open`](#csdx-launchsiteopen)
* [`csdx launch:variables:list`](#csdx-launchvariableslist)
* [`csdx launch:variables:set`](#csdx-launchvariablesset)
* [`csdx launch:variables:unset`](#csdx-launchvariablesunset)

## `csdx help [COMMAND]`

Display help for csdx.

```
USAGE
  $ csdx help [COMMAND...] [-n]

ARGUMENTS
  [COMMAND...]  Command to show help for.

FLAGS
  -n, --nested-commands  Include all nested commands in the output.

DESCRIPTION
  Display help for csdx.
```

_See code: [@oclif/plugin-help](https://github.com/oclif/plugin-help/blob/6.3.0/src/commands/help.ts)_

## `csdx launch:cache:purge`

Purge an environment's CDN cache by path, cache tags or hostnames

```
USAGE
  $ csdx launch:cache:purge [--config <value>] [-d <value>] [--org <value>] [--project <value>] [--env <value>] [--path
    <value>] [--tags <value>] [--hosts <value>]

FLAGS
  -d, --data-dir=<value>  Path to the project folder
      --config=<value>    Path to the local '.cs-launch.json' file
      --env=<value>       Environment name or UID
      --hosts=<value>     Comma-separated hostnames to purge
      --org=<value>       Organization UID
      --path=<value>      Path to purge, for example /blog. To also purge everything beneath it, end the path with /*
                          and quote it so the shell leaves it alone, for example "/blog/*"
      --project=<value>   Project name or UID
      --tags=<value>      Comma-separated cache tags to purge

DESCRIPTION
  Purge an environment's CDN cache by path, cache tags or hostnames

EXAMPLES
  $ csdx launch:cache:purge --org <org-uid> --project <name-or-uid> --env <name-or-uid> --path /blog

  $ csdx launch:cache:purge --org <org-uid> --project <name-or-uid> --env <name-or-uid> --path "/blog/*"

  $ csdx launch:cache:purge --org <org-uid> --project <name-or-uid> --env <name-or-uid> --tags header,footer

  $ csdx launch:cache:purge --org <org-uid> --project <name-or-uid> --env <name-or-uid> --hosts www.example.com
```

_See code: [src/commands/launch/cache/purge.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/cache/purge.ts)_

## `csdx launch:deployments:cancel`

Cancel a deployment of a Launch environment that is still in progress

```
USAGE
  $ csdx launch:deployments:cancel [--config <value>] [-d <value>] [--org <value>] [--project <value>] [--env <value>]
    [--deployment <value>] [--yes]

FLAGS
  -d, --data-dir=<value>    Path to the project folder
      --config=<value>      Path to the local '.cs-launch.json' file
      --deployment=<value>  Deployment UID
      --env=<value>         Environment name or UID
      --org=<value>         Organization UID
      --project=<value>     Project name or UID
      --yes                 Skip the confirmation prompt

DESCRIPTION
  Cancel a deployment of a Launch environment that is still in progress

EXAMPLES
  $ csdx launch:deployments:cancel --org <org-uid> --project <name-or-uid> --env <name-or-uid> --deployment <deployment-uid>

  $ csdx launch:deployments:cancel --org <org-uid> --project <name-or-uid> --env <name-or-uid> --deployment <deployment-uid> --yes
```

_See code: [src/commands/launch/deployments/cancel.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/deployments/cancel.ts)_

## `csdx launch:deployments:create`

Deploy a Launch environment

```
USAGE
  $ csdx launch:deployments:create [--config <value>] [-d <value>] [--org <value>] [--project <value>] [--env <value>]
    [--commit <value> | --last-upload]

FLAGS
  -d, --data-dir=<value>  Path to the project folder
      --commit=<value>    Git projects: deploy this commit. Pass --commit with no value to pick one from the recent
                          commits
      --config=<value>    Path to the local '.cs-launch.json' file
      --env=<value>       Environment name or UID
      --last-upload       FileUpload projects: redeploy the last uploaded bundle without uploading a new one
      --org=<value>       Organization UID
      --project=<value>   Project name or UID

DESCRIPTION
  Deploy a Launch environment

  Deploy a Launch environment: the branch tip or a chosen commit on a Git project, the project directory or the last
  uploaded bundle on a FileUpload project

EXAMPLES
  $ csdx launch:deployments:create --org <org-uid> --project <name-or-uid> --env <name-or-uid>

  $ csdx launch:deployments:create --org <org-uid> --project <name-or-uid> --env <name-or-uid> --commit <sha>

  $ csdx launch:deployments:create --org <org-uid> --project <name-or-uid> --env <name-or-uid> --last-upload
```

_See code: [src/commands/launch/deployments/create.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/deployments/create.ts)_

## `csdx launch:deployments:get`

Show a deployment of a Launch environment, the latest one unless --deployment names another

```
USAGE
  $ csdx launch:deployments:get [--config <value>] [-d <value>] [--org <value>] [--project <value>] [--env <value>]
    [--deployment <value>]

FLAGS
  -d, --data-dir=<value>    Path to the project folder
      --config=<value>      Path to the local '.cs-launch.json' file
      --deployment=<value>  Deployment UID
      --env=<value>         Environment name or UID
      --org=<value>         Organization UID
      --project=<value>     Project name or UID

DESCRIPTION
  Show a deployment of a Launch environment, the latest one unless --deployment names another

EXAMPLES
  $ csdx launch:deployments:get --org <org-uid> --project <name-or-uid> --env <name-or-uid>

  $ csdx launch:deployments:get --org <org-uid> --project <name-or-uid> --env <name-or-uid> --deployment <deployment-uid>
```

_See code: [src/commands/launch/deployments/get.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/deployments/get.ts)_

## `csdx launch:deployments:list`

List the deployments of a Launch environment

```
USAGE
  $ csdx launch:deployments:list [--config <value>] [-d <value>] [--org <value>] [--project <value>] [--env <value>] [--limit
    <value>] [--skip <value>]

FLAGS
  -d, --data-dir=<value>  Path to the project folder
      --config=<value>    Path to the local '.cs-launch.json' file
      --env=<value>       Environment name or UID
      --limit=<value>     Number of records to fetch (1-1000)
      --org=<value>       Organization UID
      --project=<value>   Project name or UID
      --skip=<value>      Number of records to skip

DESCRIPTION
  List the deployments of a Launch environment

EXAMPLES
  $ csdx launch:deployments:list --org <org-uid> --project <name-or-uid> --env <name-or-uid>
```

_See code: [src/commands/launch/deployments/list.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/deployments/list.ts)_

## `csdx launch:deployments:rollback`

Roll a Launch environment back to a previous deployment

```
USAGE
  $ csdx launch:deployments:rollback [--config <value>] [-d <value>] [--org <value>] [--project <value>] [--env <value>]
    [--deployment <value>] [--reason <value>] [--yes]

FLAGS
  -d, --data-dir=<value>    Path to the project folder
      --config=<value>      Path to the local '.cs-launch.json' file
      --deployment=<value>  Deployment UID
      --env=<value>         Environment name or UID
      --org=<value>         Organization UID
      --project=<value>     Project name or UID
      --reason=<value>      Why the environment is being rolled back, recorded with the rollback
      --yes                 Skip the confirmation prompt

DESCRIPTION
  Roll a Launch environment back to a previous deployment

EXAMPLES
  $ csdx launch:deployments:rollback --org <org-uid> --project <name-or-uid> --env <name-or-uid> --deployment <deployment-uid>

  $ csdx launch:deployments:rollback --org <org-uid> --project <name-or-uid> --env <name-or-uid> --deployment <deployment-uid> --reason "bad release" --yes
```

_See code: [src/commands/launch/deployments/rollback.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/deployments/rollback.ts)_

## `csdx launch:env:create`

Create an environment in a Launch project and follow its first deployment

```
USAGE
  $ csdx launch:env:create [--config <value>] [-d <value>] [--org <value>] [--project <value>] [--name <value>]
    [--branch <value>] [--framework <value>] [--build-cmd <value>] [--server-cmd <value>] [--output-dir <value>]
    [--res-mode <value>] [--auto-deploy <value>] [--cs-auth <value>] [--var <value>...] [--dotenv <value>...] [--secret
    <value>...] [--from-stack] [-a <value>]

FLAGS
  -a, --alias=<value>        Alias of a delivery token saved with csdx auth:tokens:add, used with --from-stack without a
                             prompt
  -d, --data-dir=<value>     Path to the project folder
      --auto-deploy=<value>  Deploy on every push, Git projects only (enable | disable)
      --branch=<value>       Git branch name, Git projects only
      --build-cmd=<value>    Build command
      --config=<value>       Path to the local '.cs-launch.json' file
      --cs-auth=<value>      Contentstack authentication (enable | disable)
      --dotenv=<value>...    Path to a dotenv file, absolute or relative to the current folder. On launch:variables:set
                             with --secret, - reads the dotenv text from standard input
      --framework=<value>    Framework preset (Gatsby | NextJs | CRA | CSR | Analog | Angular | Nuxt | Astro | VueJs |
                             Remix | Other)
      --from-stack           Import the variables of a Contentstack stack. Asks for the stack and a delivery token on a
                             terminal
      --name=<value>         Environment name (200 characters or fewer)
      --org=<value>          Organization UID
      --output-dir=<value>   Output directory
      --project=<value>      Project name or UID
      --res-mode=<value>     Response mode (buffered | streaming)
      --secret=<value>...    Secret KEY, repeatable or as A,B: write-only, the value can't be read back. Replaces the
                             value if KEY is already a secret. The value is never a flag: it comes from --dotenv or
                             --from-stack, else a hidden prompt, else standard input when piped
      --server-cmd=<value>   Server command
      --var=<value>...       Environment variable as KEY=VALUE, repeatable: a variable, the value can be read in the UI.
                             A KEY with no value is asked at a hidden prompt, or read from standard input when piped

DESCRIPTION
  Create an environment in a Launch project and follow its first deployment

EXAMPLES
  $ csdx launch:env:create --org <org-uid> --project <name-or-uid> --name staging --branch develop --framework NextJs --build-cmd "npm run build" --output-dir .next --res-mode buffered

  $ csdx launch:env:create --org <org-uid> --project <name-or-uid> --name staging --data-dir ./site # a FileUpload project uploads the folder

  $ csdx launch:env:create --org <org-uid> --project <name-or-uid> --name staging --var API_URL=https://api.example.test --secret STRIPE_KEY,DB_PASSWORD # each secret value is asked at a masked prompt

  $ printf '%s' "$STRIPE_KEY" | csdx launch:env:create --org <org-uid> --project <name-or-uid> --name staging --branch <branch> --framework NextJs --secret STRIPE_KEY # a single secret can be piped in
```

_See code: [src/commands/launch/env/create.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/env/create.ts)_

## `csdx launch:env:delete`

Delete an environment of a Launch project

```
USAGE
  $ csdx launch:env:delete [--config <value>] [-d <value>] [--org <value>] [--project <value>] [--env <value>] [--yes]

FLAGS
  -d, --data-dir=<value>  Path to the project folder
      --config=<value>    Path to the local '.cs-launch.json' file
      --env=<value>       Environment name or UID
      --org=<value>       Organization UID
      --project=<value>   Project name or UID
      --yes               Skip the confirmation prompt

DESCRIPTION
  Delete an environment of a Launch project

EXAMPLES
  $ csdx launch:env:delete --org <org-uid> --project <name-or-uid> --env <name-or-uid>

  $ csdx launch:env:delete --org <org-uid> --project <name-or-uid> --env <name-or-uid> --yes
```

_See code: [src/commands/launch/env/delete.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/env/delete.ts)_

## `csdx launch:env:get`

Show a single environment of a Launch project

```
USAGE
  $ csdx launch:env:get [--config <value>] [-d <value>] [--org <value>] [--project <value>] [--env <value>]

FLAGS
  -d, --data-dir=<value>  Path to the project folder
      --config=<value>    Path to the local '.cs-launch.json' file
      --env=<value>       Environment name or UID
      --org=<value>       Organization UID
      --project=<value>   Project name or UID

DESCRIPTION
  Show a single environment of a Launch project

EXAMPLES
  $ csdx launch:env:get --org <org-uid> --project <name-or-uid> --env <name-or-uid>
```

_See code: [src/commands/launch/env/get.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/env/get.ts)_

## `csdx launch:env:list`

List the environments of a Launch project

```
USAGE
  $ csdx launch:env:list [--config <value>] [-d <value>] [--org <value>] [--project <value>] [--limit <value>]
    [--skip <value>]

FLAGS
  -d, --data-dir=<value>  Path to the project folder
      --config=<value>    Path to the local '.cs-launch.json' file
      --limit=<value>     Number of records to fetch (1-1000)
      --org=<value>       Organization UID
      --project=<value>   Project name or UID
      --skip=<value>      Number of records to skip

DESCRIPTION
  List the environments of a Launch project

EXAMPLES
  $ csdx launch:env:list --org <org-uid> --project <name-or-uid>
```

_See code: [src/commands/launch/env/list.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/env/list.ts)_

## `csdx launch:env:update`

Update an environment of a Launch project

```
USAGE
  $ csdx launch:env:update [--config <value>] [-d <value>] [--org <value>] [--project <value>] [--env <value>] [--name
    <value>] [--branch <value>] [--framework <value>] [--build-cmd <value>] [--server-cmd <value>] [--output-dir
    <value>] [--res-mode <value>] [--auto-deploy <value>] [--cs-auth <value>] [--cache-priming <value>]
    [--password-protection <value>] [-u <value>] [-p] [--yes]

FLAGS
  -d, --data-dir=<value>             Path to the project folder
  -p, --password                     With --password-protection enable: read the password from standard input when there
                                     is no terminal (on a terminal it is asked at a hidden prompt)
  -u, --username=<value>             Password protection username, with --password-protection enable
      --auto-deploy=<value>          Deploy on every push, Git projects only (enable | disable)
      --branch=<value>               Git branch name, Git projects only
      --build-cmd=<value>            Build command
      --cache-priming=<value>        Cache priming (enable | disable)
      --config=<value>               Path to the local '.cs-launch.json' file
      --cs-auth=<value>              Contentstack authentication (enable | disable)
      --env=<value>                  Environment name or UID
      --framework=<value>            Framework preset (Gatsby | NextJs | CRA | CSR | Analog | Angular | Nuxt | Astro |
                                     VueJs | Remix | Other)
      --name=<value>                 Environment name (200 characters or fewer)
      --org=<value>                  Organization UID
      --output-dir=<value>           Output directory
      --password-protection=<value>  Password protection (enable | disable)
      --project=<value>              Project name or UID
      --res-mode=<value>             Response mode (buffered | streaming)
      --server-cmd=<value>           Server command
      --yes                          Skip the confirmation prompt

DESCRIPTION
  Update an environment of a Launch project

EXAMPLES
  $ csdx launch:env:update --org <org-uid> --project <name-or-uid> --env <name-or-uid> --build-cmd "npm run build"

  $ csdx launch:env:update --org <org-uid> --project <name-or-uid> --env <name-or-uid> --cache-priming disable --yes

  $ csdx launch:env:update --org <org-uid> --project <name-or-uid> --env <name-or-uid> --password-protection enable -u <username> -p

  $ printf '%s' "$PASSWORD" | csdx launch:env:update --org <org-uid> --project <name-or-uid> --env <name-or-uid> --password-protection enable -u <username> -p
```

_See code: [src/commands/launch/env/update.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/env/update.ts)_

## `csdx launch:functions:serve`

Serve cloud functions locally

```
USAGE
  $ csdx launch:functions:serve [--port <value>] [--host <value>] [-d <value>] [--type cloud|edge]

FLAGS
  -d, --data-dir=<value>  Path to the project folder
      --host=<value>      Address to listen on, an IP address or a hostname. Defaults to the loopback addresses
                          127.0.0.1 and ::1. Use 0.0.0.0 to listen on every IPv4 interface, or :: on every interface.
                          Applies to cloud functions only: --type edge always listens on 127.0.0.1.
      --port=<value>      [default: 3000, env: PORT] Port number
      --type=<option>     Type of functions to serve
                          <options: cloud|edge>

DESCRIPTION
  Serve cloud functions locally

EXAMPLES
  $ csdx launch:functions:serve

  $ csdx launch:functions:serve --type cloud

  $ csdx launch:functions:serve --type edge

  $ csdx launch:functions:serve --port <port-number>

  $ csdx launch:functions:serve --data-dir <project-folder>

  $ csdx launch:functions:serve --data-dir <project-folder> --port <port-number>

  $ csdx launch:functions:serve --host 0.0.0.0

  $ csdx launch:functions:serve --host 0.0.0.0 --port <port-number>
```

_See code: [src/commands/launch/functions/serve.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/functions/serve.ts)_

## `csdx launch:logs:get`

Read deployment, server or live logs

```
USAGE
  $ csdx launch:logs:get [--config <value>] [-d <value>] [--org <value>] [--project <value>] [--env <value>]
    [--deployment <value>] [--since <value>] [--until <value>] [--search <value>] [--cursor <value>] [--type <value>]

FLAGS
  -d, --data-dir=<value>    Path to the project folder
      --config=<value>      Path to the local '.cs-launch.json' file
      --cursor=<value>      Server logs only: resume from the cursor printed by an earlier run
      --deployment=<value>  Deployment UID
      --env=<value>         Environment name or UID
      --org=<value>         Organization UID
      --project=<value>     Project name or UID
      --search=<value>      Server logs only: show only lines containing this text, up to 256 characters
      --since=<value>       Server logs only: start of the window, relative (45s, 30m, 12hr) or an ISO 8601 timestamp
                            with an offset. Defaults to one hour before --until. Server logs are kept for 24 hours, so
                            nothing older than that is returned
      --type=<value>        Kind of logs to read (deployment | server | live). Defaults to deployment
      --until=<value>       Server logs only: end of the window, relative (45s, 30m, 12hr) or an ISO 8601 timestamp with
                            an offset. Defaults to now

DESCRIPTION
  Read deployment, server or live logs

EXAMPLES
  $ csdx launch:logs:get --org <org-uid> --project <name-or-uid> --env <name-or-uid>

  $ csdx launch:logs:get --org <org-uid> --project <name-or-uid> --env <name-or-uid> --deployment <deployment-uid> --type server --since 2h

  $ csdx launch:logs:get --org <org-uid> --project <name-or-uid> --env <name-or-uid> --type live

  $ csdx launch:logs:get --org <org-uid> --project <name-or-uid> --env <name-or-uid> --type server --search "timeout"

  $ csdx launch:logs:get --org <org-uid> --project <name-or-uid> --env <name-or-uid> --type server --cursor <cursor>
```

_See code: [src/commands/launch/logs/get.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/logs/get.ts)_

## `csdx launch:projects:create`

Create a Launch project, its first environment, and its first deployment

```
USAGE
  $ csdx launch:projects:create [--config <value>] [-d <value>] [--org <value>] [--type <value>] [--name <value>]
    [--description <value>] [--env-name <value>] [--branch <value>] [--framework <value>] [--build-cmd <value>]
    [--server-cmd <value>] [--output-dir <value>] [--res-mode <value>] [--auto-deploy <value>] [--cs-auth <value>]
    [--var <value>...] [--dotenv <value>...] [--secret <value>...] [--from-stack] [-a <value>]

FLAGS
  -a, --alias=<value>        Alias of a delivery token saved with csdx auth:tokens:add, used with --from-stack without a
                             prompt
  -d, --data-dir=<value>     Path to the project folder
      --auto-deploy=<value>  Deploy on every push, Git projects only (enable | disable)
      --branch=<value>       Git branch name, Git projects only
      --build-cmd=<value>    Build command
      --config=<value>       Path to the local '.cs-launch.json' file
      --cs-auth=<value>      Contentstack authentication (enable | disable)
      --description=<value>  Project description (255 characters or fewer)
      --dotenv=<value>...    Path to a dotenv file, absolute or relative to the current folder. On launch:variables:set
                             with --secret, - reads the dotenv text from standard input
      --env-name=<value>     Name of the environment created with the project (200 characters or fewer)
      --framework=<value>    Framework preset (Gatsby | NextJs | CRA | CSR | Analog | Angular | Nuxt | Astro | VueJs |
                             Remix | Other)
      --from-stack           Import the variables of a Contentstack stack. Asks for the stack and a delivery token on a
                             terminal
      --name=<value>         Project name (200 characters or fewer)
      --org=<value>          Organization UID
      --output-dir=<value>   Output directory
      --res-mode=<value>     Response mode (buffered | streaming)
      --secret=<value>...    Secret KEY, repeatable or as A,B: write-only, the value can't be read back. Replaces the
                             value if KEY is already a secret. The value is never a flag: it comes from --dotenv or
                             --from-stack, else a hidden prompt, else standard input when piped
      --server-cmd=<value>   Server command
      --type=<value>         Project type (GitHub | FileUpload)
      --var=<value>...       Environment variable as KEY=VALUE, repeatable: a variable, the value can be read in the UI.
                             A KEY with no value is asked at a hidden prompt, or read from standard input when piped

DESCRIPTION
  Create a Launch project, its first environment, and its first deployment

EXAMPLES
  $ csdx launch:projects:create --org <org-uid> --type GitHub --name <name> --env-name <environment> --branch main --framework NextJs --build-cmd "npm run build" --output-dir .next --res-mode buffered

  $ csdx launch:projects:create --org <org-uid> --type FileUpload --name <name> --env-name <environment> --data-dir ./site --framework Other --build-cmd "npm run build" --output-dir ./ --res-mode buffered

  $ csdx launch:projects:create --org <org-uid> --type GitHub --data-dir ./my-clone # the repository comes from the folder's GitHub remote

  $ csdx launch:projects:create --org <org-uid> --type GitHub --name <name> --env-name <environment> --var API_URL=https://api.example.test --secret STRIPE_KEY,DB_PASSWORD # each secret value is asked at a masked prompt

  $ printf '%s' "$STRIPE_KEY" | csdx launch:projects:create --org <org-uid> --type GitHub --name <name> --env-name <environment> --branch <branch> --framework NextJs --secret STRIPE_KEY # a single secret can be piped in
```

_See code: [src/commands/launch/projects/create.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/projects/create.ts)_

## `csdx launch:projects:delete`

Delete a Launch project

```
USAGE
  $ csdx launch:projects:delete [--config <value>] [-d <value>] [--org <value>] [--project <value>] [--yes]

FLAGS
  -d, --data-dir=<value>  Path to the project folder
      --config=<value>    Path to the local '.cs-launch.json' file
      --org=<value>       Organization UID
      --project=<value>   Project name or UID
      --yes               Skip the confirmation prompt

DESCRIPTION
  Delete a Launch project

EXAMPLES
  $ csdx launch:projects:delete --org <org-uid> --project <name-or-uid>

  $ csdx launch:projects:delete --org <org-uid> --project <name-or-uid> --yes
```

_See code: [src/commands/launch/projects/delete.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/projects/delete.ts)_

## `csdx launch:projects:get`

Show a single Launch project

```
USAGE
  $ csdx launch:projects:get [--config <value>] [-d <value>] [--org <value>] [--project <value>]

FLAGS
  -d, --data-dir=<value>  Path to the project folder
      --config=<value>    Path to the local '.cs-launch.json' file
      --org=<value>       Organization UID
      --project=<value>   Project name or UID

DESCRIPTION
  Show a single Launch project

EXAMPLES
  $ csdx launch:projects:get --org <org-uid> --project <name-or-uid>
```

_See code: [src/commands/launch/projects/get.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/projects/get.ts)_

## `csdx launch:projects:list`

List Launch projects in an organization

```
USAGE
  $ csdx launch:projects:list [--config <value>] [-d <value>] [--org <value>] [--limit <value>] [--skip <value>]

FLAGS
  -d, --data-dir=<value>  Path to the project folder
      --config=<value>    Path to the local '.cs-launch.json' file
      --limit=<value>     Number of records to fetch (1-1000)
      --org=<value>       Organization UID
      --skip=<value>      Number of records to skip

DESCRIPTION
  List Launch projects in an organization

EXAMPLES
  $ csdx launch:projects:list --org <org-uid>
```

_See code: [src/commands/launch/projects/list.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/projects/list.ts)_

## `csdx launch:projects:update`

Update a Launch project

```
USAGE
  $ csdx launch:projects:update [--config <value>] [-d <value>] [--org <value>] [--project <value>] [--name <value>]
    [--description <value>]

FLAGS
  -d, --data-dir=<value>     Path to the project folder
      --config=<value>       Path to the local '.cs-launch.json' file
      --description=<value>  Project description (255 characters or fewer)
      --name=<value>         Project name (200 characters or fewer)
      --org=<value>          Organization UID
      --project=<value>      Project name or UID

DESCRIPTION
  Update a Launch project

EXAMPLES
  $ csdx launch:projects:update

  $ csdx launch:projects:update --org <org-uid> --project <name-or-uid> --name <new-name>

  $ csdx launch:projects:update --org <org-uid> --project <name-or-uid> --description <new-description>
```

_See code: [src/commands/launch/projects/update.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/projects/update.ts)_

## `csdx launch:site:open`

Open the live site of an environment

```
USAGE
  $ csdx launch:site:open [--config <value>] [-d <value>] [--org <value>] [--project <value>] [--env <value>]

FLAGS
  -d, --data-dir=<value>  Path to the project folder
      --config=<value>    Path to the local '.cs-launch.json' file
      --env=<value>       Environment name or UID
      --org=<value>       Organization UID
      --project=<value>   Project name or UID

DESCRIPTION
  Open the live site of an environment

  Open an environment's live site in the browser, or print its URL when there is no terminal. On a terminal, when the
  environment has more than one domain, a picker lists them.

EXAMPLES
  $ csdx launch:site:open --org <org-uid> --project <name-or-uid> --env <name-or-uid>

  $ url=$(csdx launch:site:open --org <org-uid> --project <name-or-uid> --env <name-or-uid>)
```

_See code: [src/commands/launch/site/open.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/site/open.ts)_

## `csdx launch:variables:list`

List the variables and secrets of an environment in one table. Variable values are masked and a secret shows (write-only); a value is never printed

```
USAGE
  $ csdx launch:variables:list [--config <value>] [-d <value>] [--org <value>] [--project <value>] [--env <value>] [--limit
    <value>] [--skip <value>]

FLAGS
  -d, --data-dir=<value>  Path to the project folder
      --config=<value>    Path to the local '.cs-launch.json' file
      --env=<value>       Environment name or UID
      --limit=<value>     Number of records to fetch (1-1000)
      --org=<value>       Organization UID
      --project=<value>   Project name or UID
      --skip=<value>      Number of records to skip

DESCRIPTION
  List the variables and secrets of an environment in one table. Variable values are masked and a secret shows
  (write-only); a value is never printed

EXAMPLES
  $ csdx launch:variables:list --org <org-uid> --project <name-or-uid> --env <name-or-uid>

  $ csdx launch:variables:list --org <org-uid> --project <name-or-uid> --env <name-or-uid> --limit 20 --skip 20
```

_See code: [src/commands/launch/variables/list.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/variables/list.ts)_

## `csdx launch:variables:set`

Add or change environment variables from --var, --dotenv or a detected .env file; later sources win. Mark a key as a secret with --secret KEY: its value is write-only and is never a flag. A new secret is added, and one that already exists is replaced, without a prompt. A --secret key that is a variable moves to secrets after a confirmation, or without one with --yes, which a run without a terminal needs; a key with a client-exposed prefix such as NEXT_PUBLIC_ prints a warning first

```
USAGE
  $ csdx launch:variables:set [--config <value>] [-d <value>] [--org <value>] [--project <value>] [--env <value>] [--var
    <value>...] [--secret <value>...] [--dotenv <value>...] [--from-stack] [-a <value>] [--yes]

FLAGS
  -a, --alias=<value>      Alias of a delivery token saved with csdx auth:tokens:add, used with --from-stack without a
                           prompt
  -d, --data-dir=<value>   Path to the project folder
      --config=<value>     Path to the local '.cs-launch.json' file
      --dotenv=<value>...  Path to a dotenv file, absolute or relative to the current folder. On launch:variables:set
                           with --secret, - reads the dotenv text from standard input
      --env=<value>        Environment name or UID
      --from-stack         Import the variables of a Contentstack stack. Asks for the stack and a delivery token on a
                           terminal
      --org=<value>        Organization UID
      --project=<value>    Project name or UID
      --secret=<value>...  Secret KEY, repeatable or as A,B. The value is never a flag: it comes from --dotenv or
                           --from-stack, else a hidden prompt, else standard input when piped, except for a move without
                           a terminal, which keeps the stored value and ignores a piped value. A secret is write-only,
                           the value can't be read back. Replaces the value if KEY is already a secret. Moves KEY to
                           secrets if it is a variable.
      --var=<value>...     Environment variable as KEY=VALUE, repeatable: a variable, the value can be read in the UI. A
                           KEY with no value is asked at a hidden prompt, or read from standard input when piped
      --yes                Move variables to secrets without a prompt

DESCRIPTION
  Add or change environment variables from --var, --dotenv or a detected .env file; later sources win. Mark a key as a
  secret with --secret KEY: its value is write-only and is never a flag. A new secret is added, and one that already
  exists is replaced, without a prompt. A --secret key that is a variable moves to secrets after a confirmation, or
  without one with --yes, which a run without a terminal needs; a key with a client-exposed prefix such as NEXT_PUBLIC_
  prints a warning first

EXAMPLES
  $ csdx launch:variables:set --org <org-uid> --project <name-or-uid> --env <name-or-uid> --var API_URL=https://example.test DEBUG=true

  $ csdx launch:variables:set --org <org-uid> --project <name-or-uid> --env <name-or-uid> --dotenv .env.staging

  $ printf '%s' "$TOKEN" | csdx launch:variables:set --org <org-uid> --project <name-or-uid> --env <name-or-uid> --var API_TOKEN

  $ csdx launch:variables:set --org <org-uid> --project <name-or-uid> --env <name-or-uid> --var API_URL=https://example.test --secret STRIPE_KEY,DB_PASSWORD

  $ printf '%s' "$STRIPE_KEY" | csdx launch:variables:set --org <org-uid> --project <name-or-uid> --env <name-or-uid> --secret STRIPE_KEY

  $ printf 'STRIPE_KEY=%s\nDB_PASSWORD=%s\n' "$STRIPE_KEY" "$DB_PASSWORD" | csdx launch:variables:set --org <org-uid> --project <name-or-uid> --env <name-or-uid> --dotenv - --secret STRIPE_KEY,DB_PASSWORD

  $ csdx launch:variables:set --org <org-uid> --project <name-or-uid> --env <name-or-uid> --secret LEGACY_TOKEN --yes
```

_See code: [src/commands/launch/variables/set.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/variables/set.ts)_

## `csdx launch:variables:unset`

Remove variables and secrets from an environment, after asking for confirmation. Each --key may name a variable or a secret; the command works out which

```
USAGE
  $ csdx launch:variables:unset [--config <value>] [-d <value>] [--org <value>] [--project <value>] [--env <value>] [--key
    <value>...] [--yes]

FLAGS
  -d, --data-dir=<value>  Path to the project folder
      --config=<value>    Path to the local '.cs-launch.json' file
      --env=<value>       Environment name or UID
      --key=<value>...    Key of a variable or a secret to remove, repeatable
      --org=<value>       Organization UID
      --project=<value>   Project name or UID
      --yes               Skip the confirmation prompt

DESCRIPTION
  Remove variables and secrets from an environment, after asking for confirmation. Each --key may name a variable or a
  secret; the command works out which

EXAMPLES
  $ csdx launch:variables:unset --org <org-uid> --project <name-or-uid> --env <name-or-uid> --key API_KEY

  $ csdx launch:variables:unset --org <org-uid> --project <name-or-uid> --env <name-or-uid> --key API_KEY --key DEBUG --yes

  $ csdx launch:variables:unset --org <org-uid> --project <name-or-uid> --env <name-or-uid> --key DEBUG --key DB_PASSWORD
```

_See code: [src/commands/launch/variables/unset.ts](https://github.com/contentstack/launch-cli/blob/v2.0.0-beta/src/commands/launch/variables/unset.ts)_
<!-- commandsstop -->

# What a file upload leaves out of the zip

When a project or environment uses the FileUpload type, the CLI zips the folder you pass with `--data-dir` and uploads it. The entries below are left out so version control data, tooling state and secrets do not leave your machine.

## Left out at any depth

An entry is left out wherever it sits in the folder, for example `node_modules` and `apps/web/node_modules`, or `.env` and `apps/web/.env`. A name matches a whole path segment, `*` stands for any run of characters inside one segment, and a name with a `/` matches consecutive segments. Names are case-sensitive.

- Version control: `.git`, `.gitmodules`, `.hg`, `.svn`, `CVS`
- Dependencies and caches: `node_modules`, `.cache`, `.next`, `.now`, `.vercel`, `.yarn/cache`, `.pnp.*` (for example `.pnp.cjs`; `.pnpmfile.cjs` is kept), `__pycache__`, `.venv`, `venv`, `npm-debug.log`, `config.gypi`, `.lock-wscript`, `.wafpicke-*`, `.wafpickle-*`
- Ignore files, editor and OS files: `.npmignore`, `.dockerignore`, `.DS_Store`, `.*.swp`, `.idea`, `.vscode`
- Environment files: `.env` and every `.env.*` file (for example `.env.production`, `.env.development`, `.env.local` and `.env.example`), `.dev.vars`, `cypress.env.json`
- Platform and cloud tooling state: `.wrangler`, `.netlify`, `.firebase`, `.firebaserc`, `.amplify`, `.serverless`, `.aws`, `.azure`, `.config/gcloud`, `.docker/config.json`, `.terraform`
- Credentials and keys: `.ssh`, `id_rsa`, `id_ecdsa`, `id_ed25519`, `.netrc`, `.git-credentials`, `.htpasswd`, `.pgpass`
- Terraform state and variables: `*.tfstate`, `*.tfstate.backup`, `*.tfvars`
- The Launch config file `.cs-launch.json`, and the file you pass with `--config` when it is inside the folder

A path that only contains one of these names is kept, for example `venv-setup/`, `node_modules-explained.html`, `environment.html` and `.envrc`. A symbolic link to a left-out file or folder is left out too, and so is a link whose own name is on the list.

## Left out at the project root only

- `logs`, the folder the V1 CLI wrote its log files to. A `logs` folder deeper in the project, such as `app/logs`, is kept.
- `*.zip`, any zip file at the root, such as an earlier archive. A zip deeper in the project, such as `assets/fonts.zip`, is kept.

## Always kept

- Package-manager config the build reads: `.npmrc`, `.yarnrc`, `.yarnrc.yml`, `bunfig.toml` and `.pnpmfile.cjs`
- `.gitignore`
- `launch.json` at the project root and the `functions/` folder

## What the CLI prints

After it prepares the zip, the CLI prints `Leaving out <N> blocked path(s): <paths>`, where `<N>` counts every left-out path and `<paths>` lists their top-level folders or files once each, sorted. Nothing is printed when nothing was left out.

If a `.npmrc` or `.yarnrc.yml` that goes into the zip holds a literal token (`_authToken`, `_auth`, `_password`, `npmAuthToken` or `npmAuthIdent` set to a real value, including a literal used as the fallback of a `${VAR:-...}` reference), the CLI prints `Warning: <path> holds a literal token ...` once for each such file. The token itself is never printed. The file is still uploaded: replace the value with a `${VAR}` reference and set the token as a Launch environment variable.

## Values you kept in `.env.*` files

`.env` and every `.env.*` file are no longer uploaded, so a value your build or app reads from one is not available to Launch. Move those values to Launch environment variables, with `csdx launch:variables:set` or the `--var` and `--dotenv` flags of `csdx launch:env:create`.

# Development

- Branch from `v2-dev`.
- Install csdx 2.x, then set a region and log in with `csdx config:set:region` and `csdx auth:login`.
- Run a command from source with `node bin/dev.js <command>`, or build and link the plugin:

```sh-session
$ npm install
$ npm run prepack
$ csdx plugins:link .
$ csdx <command>
```

# Tests

The suite needs no region, login or environment file: every network call is faked with `nock`, and
`test/credential-guard.setup.ts` refuses to let a test read a real credential.

- `npm test` runs every unit and integration test in one process.
- `npm run test:coverage` does the same and enforces 100% statements, branches, functions and lines
  across all of `src`.
- `npm test -- path/to/file.test.ts` runs a single file.

# License

[MIT](https://github.com/contentstack/launch-cli/blob/main/LICENSE)
