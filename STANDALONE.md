# JKT48Connect standalone mode

The standalone Compose service uses a dedicated JKT48Connect key. Validate the provider before switching production.

## Provider and usage

[JKT48Connect](https://docs.jkt48connect.com/) supplies the calendar, event, news and member data. The [theater contract](https://docs.jkt48connect.com/docs/api/theater) includes a lineup on each row. The [news and events contract](https://docs.jkt48connect.com/docs/api/news-events) includes an article URL and summary, and event dates and venues. The [members contract](https://docs.jkt48connect.com/docs/api/members) supplies names, images and status. The SDK @jkt48/core 7.7.7 lists theater and news detail routes. The bot reads lineups from the list and requests a news detail when the list lacks content and a usable ID exists. Authentication uses the apikey query parameter. Requests disable redirects and errors omit credentials.

The [Developer Program](https://docs.jkt48connect.com/developer-program) offers up to 50,000 monthly requests for approved non-commercial fan projects. Confirm eligibility, including any donation links, and the key's terms with the provider. The [pricing page](https://docs.jkt48connect.com/pricing) lists a 1,000-call free tier and 100,000 calls for Rp 49,000 per month. An [older pricing article](https://docs.jkt48connect.com/articles/jkt48connect-pricing) describes different plans. Confirm the account's actual price and limits. The provider recommends attribution.

| Resource | Cache TTL | Calls in 31 days at continuous use |
| --- | --- | ---: |
| Theater and lineups | 15 min | 2,976 |
| Events | 1 hour | 744 |
| News list | 1 hour | 744 |
| Members | 24 hours, on demand | 31 |
| Total before detail calls or retries | | 4,495 |

The default free tier is too small. The bot caps usage at 10 calls per rolling minute and 45,000 per UTC calendar month. Provider daily and burst limits may differ. See the [rate limit guide](https://docs.jkt48connect.com/docs/guides/rate-limits). HTTP 429 pauses requests through Retry-After, with a one-minute default. Other failures use exponential backoff up to one hour. The writable directory beside DB_PATH holds the .jkt48connect cache, budget and cooldown. Concurrent callers share a request. Displays may serve labelled cache entries up to 48 hours old, or seven days for members. Automatic announcements require fresh data.

The provider advertises real-time updates and webhooks for live and news events. A lineup webhook, a delay guarantee, a complete-lineup flag and a stable show ID remain unverified. The integration uses the WIB date and minute as the show key. Duplicate slots reject the response. Explicit cancellations and past shows are excluded. A missing show does not establish cancellation. Rescheduling creates a new slot.

The bot resolves names against member.json, ignoring case, whitespace and ordering. Empty or shorter lists and unknown or ambiguous names leave the baseline intact. A substitution must appear in two distinct successful observations. A larger list establishes a new baseline quietly after two observations. This can miss genuine size changes. With a 15-minute cache, a substitution normally takes 15–30 minutes after the provider first reports it, plus the local notification tick. Source delays and outages add time. SQLite stores the baseline and pending confirmation. The initial observation can reuse matching schedule history. A crash after recording a change can lose a notice under the existing delivery policy.

## Configuration and verification

Use the existing environment file with a valid JKT48CONNECT_API_KEY and DB_PATH under ./data. Keep credentials outside the repository. Select the standalone file explicitly. It requires a nonempty key.

```sh
docker compose -f compose.standalone.yml config --quiet
docker compose -f compose.standalone.yml build
docker compose -f compose.standalone.yml run --rm --no-deps -e DB_PATH=/tmp/check.db jkt48-bot node verifyConnect.js
```

The verification process runs without Discord login or notifications. It prints counts and uses temporary storage. It checks all four lists, the latest article, unique show slots and resolution of published lineups. A nonzero exit blocks migration. Compare complete lineups and dates with a trusted reference. Observe a real substitution over multiple fresh polls and measure delay before enabling production notifications. Check cancellations, special shows, article links and event coverage separately.

The bundled roster remains the source for birthdays and live account IDs. The member list is available through /member. Numeric member details, banners and video pages return 503 in this mode. Missing event links are omitted. An article summary can link to its original source.
