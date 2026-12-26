# Economiza API: cache and rate limiter for paid APIs

Stop paying twice for the same response. Send your requests through this Actor and it caches repeated calls, paces them and enforces a daily cap.

## Features
- **Response cache:** repeated GET requests are answered from memory.
- **Request merging:** identical simultaneous requests become a single call.
- **Rate limiting:** set a maximum number of calls per minute.
- **Daily cap:** avoid surprise bills.
- **Stale fallback:** if the target API fails or a limit is hit, get the last good response (up to 24h).
- **Savings stats:** see how many calls you saved.

## Usage
Send requests to the Actor server URL with your Apify token in the `Authorization: Bearer` header.

`POST /call`

```json
{
  "url": "https://api.example.com/data",
  "method": "GET",
  "headers": { "authorization": "Bearer YOUR_API_KEY" },
  "cacheSeconds": 300,
  "perMinute": 20,
  "perDay": 500
}
```

Defaults: `cacheSeconds` 60, `perMinute` 30, `perDay` 1000.

Quick test: `GET /call?url=https://api.example.com/data` (cached for 300 seconds).

`GET /stats` returns calls sent, calls saved and savings percentage for the current day (UTC).

## Single run
Starting the Actor normally makes one request from the input and saves the result to the dataset. Use the server URL to benefit from caching.

## Response header `x-cache`
| Value | Meaning |
|---|---|
| MISS | The target API was called |
| HIT | Answered from cache |
| JUNTO | Merged with an identical request in progress |
| ANTIGO | Stale response served after a failure or limit |

## Pricing
You are charged per successful `/call` response, **including cached ones**. You save money only when your API costs more than the calls you avoid plus this fee.

## Limitations
- Cache and counters live in memory and reset when the server restarts.
- Only public HTTPS URLs on the default port are allowed.
- Redirects are not followed.
- The target call times out after 15 seconds.
- Your request headers pass through the Actor to reach your API; the code does not log or store them on disk.
