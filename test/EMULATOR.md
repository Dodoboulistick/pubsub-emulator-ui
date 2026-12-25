# Real emulator checks

The automated tests use the fake in `test/fake-emulator.ts`. It shows how the code handles a behavior, not what Google's emulator does.

To run the tests against a real one, start it, then run `npm run test:emulator`:

```sh
gcloud beta emulators pubsub start --project=local-project --host-port=127.0.0.1:8085
```

Set `E2E_EMULATOR_HOST` if it is not on `localhost:8085`.

## Not yet verified

Check restart behavior by stopping and restarting the emulator while `npm start` is running.

- Topic deleted and recreated: does the old tap survive and point at `_deleted-topic_`, or is it removed?
- Stream after an emulator restart: does the open stream error (and with which code), or stay silent forever?
- `localhost` with an IPv4-only and an IPv6-only listener
- `ListSubscriptions` returns the topic of each subscription
- Ordering enabled on every tap with immediate ack
- Message IDs restart after an emulator restart
- `ListSubscriptions` returns the whole config of each subscription (push endpoint, filter, dead-letter policy, retry policy, retain acked, expiration)
- Filter syntax errors: is a bad filter refused when the subscription is created, and with which code and text?
- Filter enforcement: does a subscription with a filter receive only the matching messages?
- Dead-letter and retry enforcement: are messages moved after the max attempts, and are the backoffs applied?
- A dead-letter topic that does not exist
- A message without data or without attributes
- An ordered publish: does it need ordering to be on somewhere first, and does a failed one block its key?
