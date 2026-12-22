# Pub/Sub Emulator UI

A small web page that shows live traffic on your local Google Cloud Pub/Sub emulator: every topic, and the messages published to it as they arrive. It runs next to your apps and does not take messages from their subscriptions.

## Run it

Requires Node >= 22.18.

```sh
npm install
npm start          # builds the page, then serves it on http://127.0.0.1:4780
npm run dev        # development: API on 4780 plus Vite on 5173 with hot reload
```

It fits into an existing `concurrently` script, for example `concurrently "gcloud beta emulators pubsub start" "npm start --prefix ../pubsub-emulator-ui"`.

Pass options after `--`, for example `npm start -- --emulator-host localhost:8086 --project my-project`.

## Options

| Flag                                        | Environment variable                                                    | Default          |
| ------------------------------------------- | ----------------------------------------------------------------------- | ---------------- |
| `--emulator-host`                           | `PUBSUB_EMULATOR_HOST`                                                  | `localhost:8085` |
| `--project`                                 | `PUBSUB_PROJECT_ID`, then `GOOGLE_CLOUD_PROJECT`, then `GCLOUD_PROJECT` | `local-project`  |
| `--port`                                    | `PUBSUB_UI_PORT`                                                        | `4780`           |
| `--max-messages` (kept per topic in memory) | -                                                                       | `1000`           |
| `--max-bytes` (kept in memory in total)     | -                                                                       | `16777216`       |

Flags win over environment variables, which win over defaults. The generic `PORT` variable is ignored on purpose.

## How it observes

For each topic the UI creates its own pull subscription named `pubsub-ui-tap--<topic>` and acknowledges what it receives. Your own subscriptions are never read, so your apps get every message exactly as before. The taps are removed when you press Ctrl+C. If a test teardown deletes them (or the emulator restarts and forgets them), they come back within about a second.

The page header shows the emulator host, the project and whether the emulator is reachable. While the emulator is down it says so and keeps the last topics and messages on screen. If you restart the UI server, an open tab reconnects by itself.

## Limits

- Messages published before a tap exists are not visible. Each topic shows "observing since" with the time its tap started.
- History lives in memory only and is gone when the UI stops.
- Only emulators on this machine are accepted (`localhost`, `127.0.0.0/8` or `[::1]`). There is no way to point it at a real Google Cloud project.
- Run one UI instance per emulator and project. Two instances would share tap names and delete each other's taps.
- The server listens on 127.0.0.1 only and refuses requests whose `Host` is not `localhost`, `127.0.0.1` or `[::1]`, and unsafe requests from other origins. It sends no CORS headers.
