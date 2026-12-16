# Launch CLI plugin

[![oclif](https://img.shields.io/badge/cli-oclif-brightgreen.svg)](https://oclif.io)

With Launch CLI, you can interact with the Contentstack Launch platform using the terminal to create, manage and deploy Launch projects.

<!-- toc -->
* [Launch CLI plugin](#launch-cli-plugin)
* [Installation steps](#installation-steps)
* [Commands](#commands)
* [Who can reach the local function server](#who-can-reach-the-local-function-server)
* [What a file-upload deployment leaves out of the zip](#what-a-file-upload-deployment-leaves-out-of-the-zip)
* [How to do development Locally?](#how-to-do-development-locally)
* [How to run tests Locally?](#how-to-run-tests-locally)
<!-- tocstop -->

# Installation steps

```sh-session
GitHub installation steps:
$ git clone clone <repo url>
$ npm install
$ npm run build
$ csdx plugins:link <plugin path>

NPM installation steps:
$ csdx plugins:install @contentstack/cli-launch
$ csdx launch
```

# Commands

```sh-session
$ csdx launch
start with launch flow <GitHub|FileUpload>
$ csdx launch:logs
To see server logs
$ csdx launch:logs --type d
To see deployment logs
$ csdx launch:functions
Run cloud functions locally
```

<!-- commandsstop -->

# Who can reach the local function server

`csdx launch:functions` accepts connections from the same machine only. To reach it from another machine, through a container port-forward or from a VM, start it with `--host 0.0.0.0`:

```sh
csdx launch:functions --host 0.0.0.0
```

That exposes your functions, which run with the project's `.env` loaded, to anyone who can reach the port. Use it only on networks you trust.

# What a file-upload deployment leaves out of the zip

When you deploy with the **FileUpload** provider, the CLI zips your project directory and uploads it. Some files are never included, so VCS data, tooling state and secrets do not leave your machine.

## Left out at any depth

A file or folder is left out wherever it appears in the project, for example `node_modules` and `apps/web/node_modules`, or `.env` and `apps/web/.env`.

- Version control: `.git`, `.gitmodules`, `.hg`, `.svn`, `CVS`
- Dependencies and caches: `node_modules`, `.cache`, `.next`, `.now`, `.vercel`, `.yarn/cache`, `.pnp.*` (for example `.pnp.cjs`; `.pnpmfile.cjs` is kept), `__pycache__`, `.venv`, `venv`, `npm-debug.log`, `config.gypi`, `.lock-wscript`, `.wafpicke-*`, `.wafpickle-*`
- Ignore files and editor state: `.npmignore`, `.dockerignore`, `.DS_Store`, `.*.swp`, `.idea`, `.vscode`
- Environment files: `.env` and every `.env.*` file (for example `.env.production`, `.env.development`, `.env.local` and `.env.example`), `.dev.vars`, `cypress.env.json`
- Platform and cloud tooling state: `.wrangler`, `.netlify`, `.firebase`, `.firebaserc`, `.amplify`, `.serverless`, `.aws`, `.azure`, `.config/gcloud`, `.docker/config.json`, `.terraform`
- Credentials and keys: `.ssh`, `id_rsa`, `id_ecdsa`, `id_ed25519`, `.netrc`, `.git-credentials`, `.htpasswd`, `.pgpass`
- Terraform state and variables: `*.tfstate`, `*.tfstate.backup`, `*.tfvars`
- The Launch config file: `.cs-launch.json`

Only whole names match. A path that merely contains a blocked name is kept, for example `venv-setup/`, `docs/node_modules-explained.html` and `environment.html`.

## Left out at the project root only

- `logs`, the folder where the CLI writes its own log files. A `logs` folder deeper in the project, such as `apps/web/logs`, is kept.
- Any top-level entry whose name contains `.zip`, such as earlier archives. A `.zip` file deeper in the project, such as `assets/bundle.zip`, is kept.

## Always kept

- Package-manager config: `.npmrc`, `.yarnrc`, `.yarnrc.yml`, `bunfig.toml`, `.pnpmfile.cjs`
- `.gitignore`
- `launch.json` at the project root and the `functions/` folder

## What the CLI prints

After the zip is prepared, the CLI prints how many entries were left out and their top-level paths. Only the topmost left-out path is listed (for example `node_modules`, not each file inside it), the list shows at most 20 paths followed by `and N more`, and nothing is printed when nothing was left out.

If `.npmrc` or `.yarnrc.yml` contains a literal auth token (for example `_authToken`, `_auth`, `_password`, `npmAuthToken` or `npmAuthIdent` set to a real value), the CLI prints one warning per file naming the file. The token itself is never printed. These files are still uploaded, so replace the literal value with a reference such as `${NPM_TOKEN}` and store the token as a Launch environment variable.

## Build values in `.env` files

Because `.env` and `.env.*` files are not uploaded, values your build or app reads from them are not available to Launch. Add them as Launch environment variables for the environment instead, either in the environment's settings in Launch or during `csdx launch` with `--variable-type` (for example `Import variables from the .env.local file` or `Manually add custom variables to the list`) and `--env-variables`.




# How to do development Locally?
- Branch out from development for development.
- Install npm: @contentstack/cli 
- Set region and log in using csdx config:set:region & csdx login

`node bin/dev <command-name>`

OR

`npm  run prepack`


`node bin/run <command-name>`

OR


```
npm run prepack

csdx plugins:link <plugin local path>

csdx <command-name>
```

# How to run tests Locally?
Step 1:- csdx config:set:region <region> Mentioned project should exists in provided org

Step 2:- csdx login

Step 3:- Create env on root level (refer: example.env file)

Step 4:- run test cases (`npm run test:unit` or `npm run test:unit:report`)



### How will changes be reflected in the CLI ?
If a patch or minor version of the launch is released, users will need to update or install the latest CLI version, which will automatically include the latest launch version.
`npm i -g @contentstack/cli`
     OR
`npm update -g @contentstack/cli`

 However, if a major version of the launch is released, a version bump is also required in CLI(Steps will be like this launch version bump -> cli version bump -> testing -> release).
