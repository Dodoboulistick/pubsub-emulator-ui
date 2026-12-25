# Pub/Sub Emulator UI

A small web page for your local Google Cloud Pub/Sub emulator. It shows live traffic while you work, lets you set up and send test cases, and runs next to your apps without taking messages from their subscriptions.

What you get:

- **Dashboard**: counters, a throughput chart for the last minute, and a table of topics.
- **All topics** and **one topic**: a live feed of messages, with pause, search and a topic filter.
- **Message detail**: the full payload as pretty JSON, text, base64 or hex, plus attributes and the ordering key.
- **Topics** and **Subscriptions**: which subscriptions receive from which topic, and the settings of each one (type, ack deadline, ordering, filter, dead-letter topic, retry policy). This is usually where you find out why an app gets no message.
- **Publish**: send a message to any topic, as text (with a JSON check) or Base64, with attributes and an ordering key.
- **Replay** and **Edit and republish**: send a message from the feed again, byte for byte, or change it first. The copies are marked `replayed`.
- **Create and delete** topics and subscriptions, pull or push, with filter, dead-letter and retry settings. A delete says first what stops working.
- Light and dark theme.

No Docker, no database. Everything stays in memory.

## Run it

Requires Node >= 22.18.

```sh
git clone <this repo> pubsub-emulator-ui
cd pubsub-emulator-ui
npm install        # also builds the page
npm start          # serves it on http://127.0.0.1:4780
```

Open http://127.0.0.1:4780. The page waits for the emulator if it is not running yet and connects by itself when it is.

- `npm run demo` starts a fake emulator with steady traffic and the UI, so you can look around without Java or gcloud. Add `-- --rate 200` for more traffic.
- `npm run dev` is only for working on this repo: the API on 4780 plus Vite on 5173 with hot reload.

Pass options after `--`, for example `npm start -- --emulator-host localhost:8086 --project my-project`.

## Run it next to your app

Add one script to the `package.json` of your own app. It starts the emulator, this UI and your app together, and stops all three on Ctrl+C:

```json
{
  "scripts": {
    "dev": "concurrently -k -n emulator,ui,app \"gcloud beta emulators pubsub start --project=local-project --host-port=127.0.0.1:8085\" \"npm start --prefix ../pubsub-emulator-ui -- --project local-project\" \"PUBSUB_EMULATOR_HOST=127.0.0.1:8085 PUBSUB_PROJECT_ID=local-project nest start --watch\""
  }
}
```

Change `../pubsub-emulator-ui` to where you cloned this repo, and `nest start --watch` to however you start your app. `concurrently` is a dev dependency of your app (`npm i -D concurrently`).

**The project must be the same one your apps use.** The emulator keeps topics and subscriptions per project, and this UI only sees the project it was started with. If the page shows no topics, check this first: the `--project` of this UI, the `--project` of the emulator and the project ID in your app must all match. The sidebar of the page shows the project it is looking at.

## Options

| Flag                                        | Environment variable                                                    | Default          |
| ------------------------------------------- | ----------------------------------------------------------------------- | ---------------- |
| `--emulator-host`                           | `PUBSUB_EMULATOR_HOST`                                                  | `localhost:8085` |
| `--project`                                 | `PUBSUB_PROJECT_ID`, then `GOOGLE_CLOUD_PROJECT`, then `GCLOUD_PROJECT` | `local-project`  |
| `--port`                                    | `PUBSUB_UI_PORT`                                                        | `4780`           |
| `--max-messages` (kept per topic in memory) | -                                                                       | `1000`           |
| `--max-bytes` (kept per topic in memory)    | -                                                                       | `16777216`       |

Flags win over environment variables, which win over defaults. The generic `PORT` variable is ignored on purpose.

The cap of `--max-bytes` applies to each topic, not to all topics together. A single message larger than it is not kept: it shows up live in the feed with a 2 KB preview only, and its detail view cannot load the rest.

The page itself keeps the latest 2,000 messages over all topics and 500 per topic. Older ones drop out of the page, not out of the UI server.

## How it observes

For each topic the UI creates its own pull subscription named `pubsub-ui-tap--<topic>` and acknowledges what it receives. Your own subscriptions are never read, so your apps get every message exactly as before, and they change only when you delete one yourself. The taps are hidden from every list and count, cannot be deleted from the UI, and are removed when you press Ctrl+C. If a test teardown deletes them (or the emulator restarts and forgets them), they come back within about a second.

The sidebar shows the emulator host and the project, and the header shows whether the emulator is reachable. While the emulator is down it says so and keeps the last topics and messages on screen. If you restart the UI server, an open tab reconnects by itself.

Subscriptions an app creates, changes or deletes show up within about a second, without a reload. The numbers on the dashboard count what this UI observed since it started. The emulator keeps no message counts and does not report a backlog, so none is shown.

## Limits

- Messages published before a tap exists are not visible. Each topic shows "observing since" with the time its tap started.
- History lives in memory only and is gone when the UI stops.
- Only emulators on this machine are accepted (`localhost`, `127.0.0.0/8` or `[::1]`). There is no way to point it at a real Google Cloud project.
- The emulator listens on `::1:8085` by default. If the page cannot reach it, start the emulator with `--host-port=127.0.0.1:8085`, as in the script above.
- Run one UI instance per emulator and project. Two instances would share tap names and delete each other's taps.
- A replayed or republished message goes to every subscription of the topic, not only the one you are debugging.
- The `replayed` badge is remembered by the open page only: it is gone after a reload.
- The server listens on 127.0.0.1 only and refuses requests whose `Host` is not `localhost`, `127.0.0.1` or `[::1]`, and unsafe requests from other origins. It sends no CORS headers.
