# Pub/Sub Emulator UI

Watch, inspect and replay the messages going through your local Google Cloud Pub/Sub emulator, without taking any away from your apps.

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/dashboard-light.png">
  <img alt="Dashboard with topic and subscription counters, a throughput chart and a table of topics" src="docs/dashboard-dark.png">
</picture>

One Node process, no Docker, no database. Clone it, start it, and keep it running next to your app.

## Features

- **Live feed** of all topics or one topic, with search, topic filter and pause.
- **Message detail**: payload as pretty JSON, text, Base64 or hex, plus attributes and ordering key.
- **Publish** to any topic, as text or Base64, with attributes and an ordering key.
- **Replay** a message byte for byte, or **edit and republish** it. The copies are marked `replayed`.
- **Topics and subscriptions**: see who receives from what, with ack deadline, filter, dead-letter and retry settings. Often the fastest way to find out why an app gets nothing.
- **Create and delete** topics and pull or push subscriptions. A delete first says what will stop working.
- **Dashboard** with counters and throughput, in a light or dark theme.

![A message opened next to the live feed](docs/message.png)

## Quick start

You need [Node.js](https://nodejs.org) 22.18 or later.

```sh
git clone https://github.com/Dodoboulistick/pubsub-emulator-ui.git
cd pubsub-emulator-ui
npm install
npm run demo   # try it with a built-in fake emulator and sample traffic
```

Then open http://127.0.0.1:4780. The demo needs neither Java nor the Google Cloud CLI.

## Use it with your emulator

The [Pub/Sub emulator](https://cloud.google.com/pubsub/docs/emulator) ships with the Google Cloud CLI and needs Java.

```sh
gcloud beta emulators pubsub start --project=local-project --host-port=127.0.0.1:8085
```

In a second terminal, from this repository:

```sh
npm start -- --emulator-host 127.0.0.1:8085 --project local-project
```

The order does not matter: the UI waits for the emulator and connects when it is up.

> [!IMPORTANT]
> Use the same project ID for the emulator, this UI and your app. The emulator keeps topics per project, so a mismatch shows up as an empty list. The sidebar shows which project the UI is looking at.

### Start everything with one command

On macOS or Linux, add a script like this to your own app's `package.json`, after `npm i -D concurrently`. Ctrl+C stops all three.

```json
{
  "scripts": {
    "dev": "concurrently -k -n emulator,ui,app \"gcloud beta emulators pubsub start --project=local-project --host-port=127.0.0.1:8085\" \"npm start --prefix ../pubsub-emulator-ui -- --emulator-host 127.0.0.1:8085 --project local-project\" \"PUBSUB_EMULATOR_HOST=127.0.0.1:8085 PUBSUB_PROJECT_ID=local-project nest start --watch\""
  }
}
```

Replace `../pubsub-emulator-ui` with the path to your clone, and `nest start --watch` with the command that starts your app.

## Configuration

Pass flags after `--`, as in `npm start -- --port 5000`. Flags win over environment variables.

| Flag              | Environment variable                                                    | Default              |
| ----------------- | ----------------------------------------------------------------------- | -------------------- |
| `--emulator-host` | `PUBSUB_EMULATOR_HOST`                                                  | `localhost:8085`     |
| `--project`       | `PUBSUB_PROJECT_ID`, then `GOOGLE_CLOUD_PROJECT`, then `GCLOUD_PROJECT` | `local-project`      |
| `--port`          | `PUBSUB_UI_PORT`                                                        | `4780`               |
| `--max-messages`  |                                                                         | `1000` per topic     |
| `--max-bytes`     |                                                                         | `16777216` per topic |

A message larger than `--max-bytes` appears in the feed with a 2 KB preview only. The browser tab keeps the latest 2,000 messages overall and 500 per topic.

## How it works

The browser cannot speak gRPC, so a small Node server sits between it and the emulator. For each topic, that server creates its own pull subscription, named `pubsub-ui-tap--<topic>`, and acknowledges what it receives.

Your subscriptions are never read, so your apps get every message as before. The taps are hidden from the UI, recreated if something deletes them, and removed when you stop the server with Ctrl+C.

## Good to know

- Messages published before the UI started watching a topic are not visible. Each topic shows when watching began.
- History is kept in memory and is gone when the server stops.
- Replayed and republished messages reach **every** subscription of the topic.
- The `replayed` mark does not survive a page reload.
- Run one UI per emulator and project. Two would remove each other's taps.

## Security

This is a local development tool with no authentication.

- It only connects to an emulator on your machine (`localhost`, `127.0.0.0/8` or `[::1]`), so it cannot be pointed at a real Google Cloud project.
- It listens on `127.0.0.1` only, rejects unknown `Host` headers and cross-origin writes, and sends no CORS headers.

## Development

```sh
npm run dev           # API on 4780, Vite with hot reload on 5173
npm test              # tests against the fake emulator
npm run typecheck
npm run lint
npm run test:emulator # tests against a real emulator
```

The server is in `server/`, the React app in `web/`, and the types they share in `shared/`. The automated tests run against a fake emulator; see [test/EMULATOR.md](test/EMULATOR.md) for what still needs checking against Google's.

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org).

## License

[MIT](LICENSE)

This project is not affiliated with or endorsed by Google.
