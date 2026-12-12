[![CI](https://github.com/msgbyte/tianji/actions/workflows/ci.yaml/badge.svg)](https://github.com/msgbyte/tianji/actions/workflows/ci.yaml)
[![Build Reporter Release](https://github.com/msgbyte/tianji/actions/workflows/reporter-release.yml/badge.svg)](https://github.com/msgbyte/tianji/actions/workflows/reporter-release.yml)
[![Docker Build CI](https://github.com/msgbyte/tianji/actions/workflows/ci-docker.yaml/badge.svg)](https://github.com/msgbyte/tianji/actions/workflows/ci-docker.yaml)
![Docker Pulls](https://img.shields.io/docker/pulls/moonrailgun/tianji)
![Docker Image Size](https://img.shields.io/docker/image-size/moonrailgun/tianji)
![Tianji Visitor](https://app.tianji.dev/telemetry/clnzoxcy10001vy2ohi4obbi0/cltjxvcwm02wdut4e106maek7/badge.svg?url=http://github.com/msgbyte/tianji)

# Tianji

<img src="./website/static/img/logo.svg" width="128" />

**All-in-One Insight Hub**

`Website analytics` + `Uptime Monitor`  + `Server Status` = `Tianji`

All in one project!

## Motivation

During our observations of the website. We often need to use multiple applications together. For example, we need analysis tools such as `GA`/`umami` to check pv/uv and the number of visits to each page, we need an uptime monitor to check the network quality and connectivity of the server, and we need to use prometheus to obtain the status reported by the server to check the quality of the server. In addition, if we develop an application that allows open source deployment, we often need a telemetry system to help us collect the simplest information about other people's deployment situations.

I think these tools should serve the same purpose, so is there an application that can integrate these common needs in a lightweight way? After all, most of the time we don't need very professional and in-depth functions. But in order to achieve comprehensive monitoring, I need to install so many services.

It's good to specialize in one thing, if we are experts in related abilities we need such specialized tools. But for most users who only have lightweight needs, an **All-in-One** application will be more convenient and easier to use.

## Roadmap

- [x] website analysis
- [x] monitor
  - [x] support passive reception of results
- [x] server status
- [x] problem notification
- [x] telemetry
- [x] openapi
- [x] website
- [x] team collaboration
- [x] utm track
- [x] waitlist
- [x] survey
  - [ ] survey page
- [x] hooks
- [x] helm install support
  - [x] allow install from public
- [x] improve monitor reporter usage
  - [x] uninstall guide
  - [x] download from server
  - [x] custom params guide

## Preview

![](./website/static/img/preview/1.png)

![](./website/static/img/preview/2.png)

![](./website/static/img/preview/3.png)

![](./website/static/img/preview/4.png)

![](./website/static/img/preview/5.png)

![](./website/static/img/preview/6.png)

## Setup

### Docker Compose

Run the included Compose stack from the repository root:

```bash
docker compose up -d
```

This starts both the `tianji` application and its `postgres` database. The application is available at `http://localhost:12345` by default.

### Environment

For local source development, create the server environment file before starting the dev server:

```bash
cp .env.example src/server/.env
```

At minimum, configure `DATABASE_URL` with the PostgreSQL connection string used by the server, for example:

```ini
DATABASE_URL="postgresql://tianji:tianji@localhost:5432/tianji?schema=public"
```

`OPENAPI_KEY` is only needed for the translation auto-generation command below.

### Development testing CLI

Create historical fixtures or continuously simulate server heartbeats and
application/website events with the dedicated repository testing CLI:

```bash
pnpm test:cli --help
pnpm test:cli seed all --workspace-id <workspace-id> --count 200 --days 30 --dry-run
pnpm test:cli server --url http://localhost:12345 --workspace-id <workspace-id>
pnpm test:cli application --url http://localhost:12345 --application-id <application-id>
```

Remove `--dry-run` to create new Demo resources. Live simulations run until Ctrl+C
or a configured `--duration`. The `pnpm seed` alias remains available. See the
[testing CLI guide](./src/server/tests/cli/README.md) for website events, intervals,
online/offline testing, and verification boundaries.

## Translation

### Add a new translation

modify those file:
- `src/client/i18next-toolkit.config.cjs` in this file, edit country code
- `src/client/utils/i18n.ts` in this file, add for display

Then, run below code to auto generate

```bash
cd src/client
pnpm install
pnpm run translation:extract
pnpm run translation:translate # this will call chatgpt to run auto translation, so you need set env `OPENAPI_KEY` to make sure run correct
```

Then manual check translation file in `src/client/public/locales`

### Improve translation

Direct update  `src/client/public/locales`

## Open Source

`Tianji` is open source with `Apache 2.0` license.

And its inspired by `umami` license which under `MIT` and `uptime-kuma` which under `MIT` license too

### One-Click Deployment

[![Deploy on Hostinger](https://assets.hostinger.com/vps/deploy.svg)](https://www.hostinger.com/vps/docker-hosting?compose_url=https://github.com/msgbyte/tianji/)

[![Deploy on Sealos](https://cdn.jsdelivr.net/gh/labring-actions/templates@main/Deploy-on-Sealos.svg)](https://cloud.sealos.io/?openapp=system-template%3FtemplateName%3Dtianji)

[![Deploy to RepoCloud](https://d16t0pc4846x52.cloudfront.net/deploylobe.svg)](https://repocloud.io/details/?app_id=270)

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/msgbyte/tianji)

[![Run on ClawCloud](https://raw.githubusercontent.com/ClawCloud/Run-Template/refs/heads/main/Run-on-ClawCloud.svg)](https://template.run.claw.cloud/?referralCode=TNW6NVWTLHPQ&openapp=system-fastdeploy%3FtemplateName%3Dtianji)

[![Deploy on ZopDay](https://zop.dev/deploytozopday-inkhard.svg)](https://zop.dev/zopday/app/deploy?image=moonrailgun/tianji:latest&port=12345)
