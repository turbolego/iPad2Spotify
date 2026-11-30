# iPad2Spotify

A Spotify currently-playing dashboard designed for an iPad 2 running Safari/iOS 9.3.6. It shows album artwork, track information, playback state, and playback controls while Spotify plays on another device.

The frontend uses old-browser-compatible ES5 JavaScript and `XMLHttpRequest`. Spotify credentials and tokens are handled by Vercel Functions, not by the iPad browser.

Since we need to use Vercel anyways, the webapp creates a shortcode for a "badge" you can add to your github profile or anywhere displaying the song played last:

[![Last played on Spotify](https://ipad2spotify.vercel.app/api/badge/1170009226.svg)](https://ipad2spotify.vercel.app/)

<img width="1920" height="1080" alt="image" src="https://github.com/user-attachments/assets/cb0c0bec-ef17-40f6-b6ff-782786272c0a" />


## Winamp Mode

**Winamp Mode** is a Winamp 2.x-style remote control and display for Spotify: main window, equalizer, playlist and a Milkdrop window, drawn with the original Winamp 2.91 base-skin bitmaps. See [Features](#features) for how it behaves and what it deliberately does not do.

<img width="420" height="420" alt="4499" src="https://github.com/user-attachments/assets/9d934f26-f5d6-4f58-95dc-df640e9c3e9a" />

Credits and notices:
- Skin bitmaps: the Winamp 2.91 base skin (`vendor/winamp-skin/base-2.91`), as distributed with [Webamp](https://github.com/captbaritone/webamp) (MIT) by Jordan Eldredge and [winamp2-js](https://github.com/rvpanoz/winamp2-js). Sprite coordinates follow Webamp's skin sprite map. `scripts/build-winamp-skin.py` converts the BMPs into the PNG sheets the page uses.
- Milkdrop window: [OldMilk](https://github.com/turbolego/OldMilk), vendored in `vendor/oldmilk` from the `@turbolego/oldmilk` 0.1.2 baseline with renderer fixes also contributed upstream in [commit 2dea92a](https://github.com/turbolego/OldMilk/commit/2dea92afea39ecae3052af1c9e2e54c8dc4af449). The app keeps its own host-driven integration rather than OldMilk's standalone auto-start.
- Winamp is a trademark of Winamp SA / Nullsoft. This project is not affiliated with Winamp.

## What this project solves

An iPad 2 Home Screen web app runs in fullscreen mode, but interactive Spotify OAuth may open normal Safari. This project uses a two-step flow:

1. Open the deployed app in normal Safari on any device and select **Login to Spotify and get pairing code**.
2. Complete Spotify authorization. The callback displays a short-lived pairing code.
3. Open the deployed app from the iPad Home Screen.
4. Select **Enter pairing code** and enter the code.
5. The fullscreen app receives its own secure session and displays playback.

The pairing code expires after ten minutes and is deleted after it is claimed. The Home Screen app does not need to open Spotify login again unless its session expires.

## Architecture

The app has three separate paths: authorized Spotify playback control, free song-feature lookup for generated visuals, and public SVG badges. Vercel serves static files and runs request-driven Node.js functions; there is no server-side playback polling loop. Spotify streams audio to the active Spotify device, **not to this dashboard**.

### System overview

```mermaid
flowchart TB
  subgraph Clients["Clients"]
    Login["Normal browser<br/>Spotify login and pairing code"]
    iPad["iPad Home Screen app / Safari<br/>index.html, app.js, ES5 and XHR"]
    Winamp["Winamp controller<br/>winamp.js and bitmap skin"]
    Milk["OldMilk<br/>WebGL or Canvas 2D"]
    Prefs["localStorage<br/>view, EQ, layout and background"]
    Memory["Browser memory<br/>20 feature profiles with plans<br/>current-track fallback plan and BPM"]
    GitHub["GitHub README / image proxy"]
    iPad --> Winamp
    Winamp -->|"48 generated bands"| Milk
    iPad --- Prefs
    Winamp --- Memory
  end
  subgraph Vercel["Vercel deployment"]
    CDN["Static assets / CDN"]
    Auth["/api/auth/*<br/>OAuth, pairing and logout"]
    Playback["/api/spotify/*<br/>state, commands and search"]
    Features["/api/vis-map<br/>validated song features<br/>server-generated visual plans"]
    Badge["/api/badge/*<br/>public SVG generation"]
    Helpers["_lib.js and _kv.js<br/>encrypted sessions, HTTP and Redis"]
  end
  subgraph Services["External services"]
    Accounts["Spotify Accounts<br/>authorization and token refresh"]
    Spotify["Spotify Web API<br/>metadata and playback commands"]
    Recco["ReccoBeats API<br/>first feature provider"]
    MB["MusicBrainz API<br/>fallback ISRC-to-recording lookup"]
    AB["AcousticBrainz API<br/>archived recording descriptors"]
    Redis[("Upstash Redis<br/>pairing, badges, caches and limits")]
    Artwork["Spotify image CDN<br/>album artwork"]
    Audio["Spotify playback service"]
    Device["Active Spotify device<br/>actual audio playback"]
  end
  CDN -->|"HTML, CSS, scripts and skin assets"| iPad
  Login <-->|"OAuth redirects and pairing code"| Auth
  iPad <-->|"pairing and HttpOnly session cookie"| Auth
  iPad <-->|"same-origin XHR"| Playback
  Winamp <-->|"same-origin XHR, no audio"| Features
  Auth --> Helpers
  Playback --> Helpers
  Features --> Helpers
  Badge --> Helpers
  Helpers -->|"OAuth and access-token refresh"| Accounts
  Helpers -->|"shared state where needed"| Redis
  Playback <-->|"authorized requests"| Spotify
  Badge -->|"current or recently played track"| Spotify
  Features -->|"first"| Recco
  Features -->|"fallback when ISRC is available"| MB
  Features -->|"matched MusicBrainz recording ID"| AB
  Artwork -->|"cover image"| iPad
  Badge -->|"fetch and embed cover image"| Artwork
  GitHub -->|"public SVG URL"| Badge
  Badge -->|"SVG with cache headers"| GitHub
  Spotify -->|"remote playback commands"| Device
  Audio -->|"audio stream"| Device
```

All API calls from the iPad are same-origin. Spotify secrets and refresh-token handling stay inside Vercel; the browser holds an encrypted `HttpOnly` session cookie, not a readable Spotify token. Feature providers receive public recording identifiers only. Local preferences are persistent, but feature profiles and manual BPM overrides are memory-only.

The overview groups routes by responsibility. The optional deprecated Spotify Audio Analysis route is shown separately in the rendering diagram below; it is not part of normal playback or the default feature lookup.

### OAuth and fullscreen pairing

Normal Safari and the Home Screen app may have separate cookie stores. The short-lived Redis pairing record transfers authorization without requiring OAuth inside the fullscreen app.

```mermaid
sequenceDiagram
  actor User
  participant Browser as Normal browser
  participant Auth as Vercel auth functions
  participant Accounts as Spotify Accounts
  participant API as Spotify Web API
  participant Redis as Upstash Redis
  participant iPad as Home Screen app
  participant Playback as Vercel playback function
  User->>Browser: Select Login to Spotify
  Browser->>Auth: GET /api/auth/login
  Auth-->>Browser: Set OAuth state cookie and redirect
  Browser->>Accounts: Authorize requested scopes
  Accounts-->>Browser: Redirect with authorization code and state
  Browser->>Auth: GET /api/auth/callback
  Auth->>Auth: Validate OAuth state
  Auth->>Accounts: Exchange authorization code
  Accounts-->>Auth: Access token and refresh token
  Auth->>API: GET /v1/me
  API-->>Auth: Account ID when available
  Auth->>Redis: SET pair code and authorization record, TTL 10 minutes
  Auth-->>Browser: Display pairing code
  User->>iPad: Enter the displayed code
  iPad->>Auth: POST /api/auth/pair
  Auth->>Redis: GET pairing record, then DEL claimed code
  Auth->>Auth: Encrypt session with deployment secret
  opt An account badge already exists
    Auth->>Redis: Refresh existing badge authorization
  end
  Auth-->>iPad: Set Secure HttpOnly session cookie
  iPad->>Playback: GET /api/spotify/currently-playing with cookie
  Playback->>Playback: Decrypt session
  Playback->>Accounts: Refresh access token
  Accounts-->>Playback: Access token
  Playback->>API: GET /v1/me/player/currently-playing
  API-->>Playback: Track, progress, playback state and ISRC
  Playback-->>iPad: JSON playback state
  Note over iPad,Playback: Further checks are initiated by the visible app
  Note over Playback,Redis: Normal playback polling does not access Redis
```

Disconnect clears the app's session cookie; revoking authorization in Spotify is a separate action. Old Redis-backed sessions are migrated once, as described in [Redis usage](#redis-usage).

### Prioritized song-feature lookup

Winamp requests features only while active. A missing ISRC does not prevent ReccoBeats lookup, but it prevents the MusicBrainz/AcousticBrainz fallback.

```mermaid
flowchart TD
  Track["Current Spotify track<br/>ID, optional ISRC and duration"] --> BrowserCache{"Matching profile<br/>in browser memory?"}
  BrowserCache -->|"yes"| Profile["Validated provider profile"]
  BrowserCache -->|"no"| Route["GET /api/vis-map<br/>validate request and paired session"]
  Route --> ReccoCache{"ReccoBeats Redis cache"}
  ReccoCache -->|"positive hit"| Compile["Vercel visual-plan compiler<br/>public/js/visual-plan.js<br/>rhythm, chroma and temporal envelopes"]
  ReccoCache -->|"cached miss"| Fallback{"ISRC available?"}
  ReccoCache -->|"uncached"| Gate{"Shared cooldown and<br/>lookup rate limit allow access?"}
  Gate -->|"yes"| Lookup["ReccoBeats: GET /v1/track?ids=SpotifyID<br/>then GET /v1/track/ReccoID/audio-features"]
  Gate -->|"busy or cooling down"| Fallback
  Lookup --> ReccoValid{"Exact recording match<br/>and valid tempo/features?"}
  ReccoValid -->|"yes"| Normalize["Normalize tempo, energy,<br/>danceability, loudness and key"]
  Normalize --> SaveRecco["Cache ReccoBeats profile<br/>7 days"]
  SaveRecco --> Compile
  ReccoValid -->|"missing, invalid or unavailable"| Fallback
  Fallback -->|"yes"| ArchiveCache{"AcousticBrainz Redis cache"}
  Fallback -->|"no"| Error["Explicit unavailable/error response"]
  ArchiveCache -->|"positive hit"| Compile
  ArchiveCache -->|"cached miss"| Error
  ArchiveCache -->|"uncached"| MusicBrainz["Shared rate limit, then MusicBrainz<br/>GET /ws/2/isrc/ISRC?fmt=json"]
  MusicBrainz --> Match{"One recording matches<br/>the track duration?"}
  Match -->|"yes"| Archive["AcousticBrainz<br/>GET /api/v1/low-level?recording_ids=MBID"]
  Match -->|"no or request fails"| Error
  Archive --> ArchiveValid{"Archive duration and<br/>features valid?"}
  ArchiveValid -->|"yes"| SaveArchive["Normalize and cache archive profile<br/>7 days"]
  SaveArchive --> Compile
  ArchiveValid -->|"no or request fails"| Error
  ReccoCache -->|"cache unavailable"| Error
  Compile --> Profile
  Profile --> Visuals["Generated visual bands<br/>source label identifies provider and server plan"]
  Error --> Generated["Server-generated fallback plan when reachable<br/>otherwise local track-ID visuals"]
  Generated --> Visuals
```

Confirmed misses are cached for one hour; transient outages are not stored as missing songs. ReccoBeats `Retry-After` establishes a shared cooldown, and a final HTTP 429/503 permits one delayed browser retry for the same active track. Rate/storage failures prevent uncontrolled upstream requests. Recording durations must agree within five seconds; ambiguous matches are rejected. An explicit manual BPM overrides either provider's tempo until the track changes or the page reloads.

### Browser rendering and the optional legacy bridge

The regular dashboard, minimalist view and Winamp controller all consume the same playback state from `app.js`. Winamp owns the render loop; the bridge does not create a second animation loop.

```mermaid
flowchart LR
  State["app.js playback state<br/>track, progress, duration and pause state"] --> UI["Regular / minimalist dashboard"]
  State --> Clock["Winamp playback clock<br/>interpolates position while playing"]
  State --> Clear["Clear stale legacy analysis<br/>on track change or no active track"]
  Features["Vercel response<br/>provider features and generated visual plan"] --> Profile["Current visual profile"]
  Seed["Server-generated fallback plan<br/>or local track-ID fallback"] --> Profile
  BPM["Optional current-track BPM<br/>memory only, no per-song storage"] -->|"override tempo"| Profile
  Profile --> Spectrum["Deterministic spectrum generator<br/>rhythm patterns, chroma, temporal envelopes<br/>playback time, duration and EQ"]
  Clock --> Spectrum
  EQ["Winamp EQ and preamp<br/>visual weighting only"] --> Spectrum
  Spectrum --> Main["Main analyzer / oscilloscope<br/>Canvas 2D"]
  Spectrum --> Bands["48 generated bands"]
  Bands --> Milk["OldMilk setBands and render<br/>WebGL, or Canvas 2D fallback"]
  Legacy["Optional /api/spotify/audio-analysis<br/>deprecated, eligible apps only"] -.-> Engine["audio-analysis-engine.js<br/>analysis-derived bands and clock"]
  Engine -.->|"when explicitly loaded for this track"| Main
  Engine -.->|"when explicitly loaded for this track"| Milk
  State -.->|"playback lifecycle signals"| Bridge["winamp-vis-renderer.js<br/>compatibility hooks, no separate loop"]
  Clear -.-> Engine
```

The default path never automatically requests Spotify Audio Analysis. OldMilk receives generated, descriptor-shaped bands, **not captured audio, a live FFT, or accurate beat timestamps**. A bounded perceptual response to low-frequency levels and overall band activity drives preset expansion, color and brightness in both WebGL and Canvas 2D, plus WebGL feedback zoom; even low-level inputs remain visibly responsive rather than leaving a mostly time-driven idle pattern. The input bands and provider descriptors are not amplified or relabeled as measured audio. Animation follows play/pause, seek and track duration; rendering stops while Winamp or the page is hidden. EQ and manual tempo affect visuals only, not Spotify's sound. See [Free song-data alternatives for OldMilk](#free-song-data-alternatives-for-oldmilk) for provider limitations and policy considerations.

The vendored renderer uses 48 CPU bands averaged into 16 WebGL uniforms for older GPUs. Beat peaks also affect ribbon width and star size/brightness; Canvas 2D ring radii are clamped to prevent strong peaks from interrupting rendering. Winamp calls `setBands` and `render(playbackSeconds)` from its single loop. The standalone auto-initialization remains available in upstream OldMilk, but is intentionally omitted from this app's copy.

Generated bands use a higher visual-energy floor and a bounded sensitivity curve to keep quiet descriptors from collapsing the analyzer to one or two pixels. OldMilk's bass/activity response uses soft knees rather than early hard ceilings, so stronger bands still vary on beats. This app-specific sensitivity tuning changes neither provider BPM nor Spotify audio; EQ gain and track fades apply after the band curve, and paused playback still freezes both displays. The optional legacy measured-band path is unchanged.

### Vercel-generated visualization data

`GET /api/vis-map` compiles a compact `visual_plan` on the server using the matched ReccoBeats or AcousticBrainz features, track ID and duration. OldMilk still renders locally; Vercel does not render video or capture Spotify audio.

The versioned plan contains:

- `version`, `generated: true`, `track_id`, `duration_ms` and `bpm` for validation and provenance.
- `patterns`: 16-beat kick/snare patterns and 32 half-beat hat levels, shaped by danceability and onset density.
- `chroma`: 12 generated visual pitch-class weights inspired by key and major/minor mode, not an extracted chromagram.
- `sections`: at most 65 timestamped intensity, bass and brightness control points. The browser smoothly interpolates these procedural envelopes to vary the visual character throughout the track.

These are **authored procedural rhythms and visual sections, not detected song structure, beat offsets or audio measurements**. Unknown descriptors use deterministic track-ID defaults. Provider errors retain their HTTP status, reason and retry behavior while supplying a generated fallback plan after authentication; network failures retain the existing local generator. The source label includes `(server plan)` when a validated plan is in use.

Plans remain below 12 KB, including for the maximum supported 24-hour duration. Compilation uses the existing cached descriptors and adds no Redis operations, per-frame requests, paid services or persistent browser storage. Only the already bounded in-memory feature cache retains successful plans. Clients check identity, duration, tempo, version, array bounds and ordered timestamps before using them. Manual BPM changes the pattern timing without altering duration-based envelopes and remains temporary.

No additional environment variables or dependency installation are needed. Deploy the latest main branch and reload the player to load the updated, cache-versioned scripts. A `(server plan)` source label confirms that the client accepted the server-generated data; without it, the local generator remains available. If visuals appear frozen, first check that Spotify reports active playback and that the page and Milkdrop window are visible.

## Adaptive playback updates

The iPad starts the currently-playing request; Vercel does not independently poll Spotify on a timer. Vercel is needed because it holds the Spotify Client Secret, refreshes access tokens, and performs the authorized Spotify request on behalf of the browser.

Playback polling does not use Redis at all for current encrypted-cookie sessions. The paired session (the Spotify refresh token) is stored in an encrypted, `HttpOnly` cookie that only the Vercel Functions can decrypt, so each check is simply iPad → Vercel → Spotify. Redis is used for pairing codes, badge records, shared endpoint limits, and Winamp song-feature caches/cooldowns; feature requests are separate from playback polling (see [Redis usage](#redis-usage)).

To reduce Vercel Function invocations, the Home Screen app uses adaptive polling. When nothing is playing or playback is paused, it checks approximately every 60 seconds. During playback it checks approximately every 30 seconds, with a shorter check near the end of a track so the next song can be detected. When the Home Screen app is hidden or backgrounded, polling stops completely and resumes immediately when the page becomes visible again.

The player includes a **Refresh now** button for an immediate check. When the player says **Nothing playing**, this may mean that Spotify has no active controllable playback, or simply that the first optimized background check has not occurred yet. Automatic checks can take up to 60 seconds; select **Refresh now** after starting Spotify on another device rather than waiting.

During a request, the button changes to **Checking…** and displays a small loading animation. The animation uses ordinary CSS and remains compatible with Safari on iOS 9.3.6.

## Fork and deploy your own copy

Alternative 1: Use this button:

[![Deploy to Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fturbolego%2FiPad2Spotify&project-name=ipad2spotify&repository-name=ipad2spotify&integration-ids=oac_V3R1GIpkoJorr6fqyiwdhl17&env=SPOTIFY_CLIENT_ID&envDescription=Spotify%20app%20Client%20ID%20from%20the%20Spotify%20Developer%20Dashboard&envLink=https%3A%2F%2Fdeveloper.spotify.com%2Fdashboard&env=SPOTIFY_CLIENT_SECRET&envDescription=Spotify%20app%20Client%20Secret%20from%20the%20Spotify%20Developer%20Dashboard%20%28server-only%2C%20mark%20sensitive%29&envLink=https%3A%2F%2Fdeveloper.spotify.com%2Fdashboard&env=APP_ORIGIN&envDescription=Optional.%20Production%20origin%2C%20e.g.%20https%3A%2F%2Fyour-project.vercel.app.%20Used%20for%20the%20Spotify%20redirect%20URI.%20No%20trailing%20slash.&envLink=https%3A%2F%2Fvercel.com%2Fdocs%2Fenvironment-variables)

### 1. Fork this repository

Open [github.com/turbolego/iPad2Spotify](https://github.com/turbolego/iPad2Spotify) and select **Fork**. Choose your own GitHub account or organization and create the fork.

You can also clone the fork locally if you want to make changes:

```bash
git clone https://github.com/YOUR-GITHUB-USERNAME/iPad2Spotify.git
```

No build step or package installation is required.

### 2. Create a Spotify Developer app

Sign in to the [Spotify Developer Dashboard](https://developer.spotify.com/dashboard) with the Spotify account whose playback should be displayed.

Select **Create app** and enter an app name and description. After creation:

1. Copy the **Client ID**.
2. Reveal and copy the **Client Secret**.
3. Keep the Client Secret private.

Do not commit the Client Secret to GitHub or place it in `index.html`, `app.js`, a URL, or any browser-visible file.

Spotify documentation: [Apps](https://developer.spotify.com/documentation/web-api/concepts/apps)

### 3. Import the fork into Vercel

Open the [Vercel Dashboard](https://vercel.com/dashboard):

1. Select **Add New → Project**.
2. Find your fork of `iPad2Spotify`.
3. Select **Import**.
4. Use the repository root as the Root Directory.
5. Choose **Other** as the Framework Preset, or leave automatic detection enabled.
6. Leave Build Command and Install Command empty. The `vercel.json` setting keeps the repository root as the Output Directory.
7. Select **Deploy**.

Vercel automatically exposes files under `api/` as serverless functions. The project is a plain static frontend plus Vercel Functions and needs no build command.

Copy the production URL, for example:

```text
https://your-project.vercel.app
```

### 4. Create the Redis/KV storage

The pairing flow needs a small shared database because Spotify login happens in normal Safari while the pairing code is entered in the separate fullscreen Home Screen app. Redis usage is small; see [Redis usage](#redis-usage).

In the Vercel project:

1. Open the **Storage** tab.
2. Select **Create Database** or **Connect Store**.
3. Choose the available **Upstash Redis** integration.
4. Create a database and connect it to this Vercel project.
5. Select the **Production** environment.

The integration should add these variables to the project:

```text
KV_REST_API_URL
KV_REST_API_TOKEN
```

The current implementation uses the normal read/write token. Do not use `KV_REST_API_READ_ONLY_TOKEN` for `KV_REST_API_TOKEN`, because the application must create, read, and delete pairing and badge records.

If the integration provides equivalent variables with different names, add aliases in Vercel:

```text
KV_REST_API_URL   = your Redis REST URL
KV_REST_API_TOKEN = your Redis REST read/write token
```

Upstash’s Vercel integration is documented at [Upstash for Vercel](https://vercel.com/marketplace/upstash).

### 5. Add Vercel environment variables

Open:

```text
Vercel project → Settings → Environment Variables
```

Add these variables for **Production**:

```text
SPOTIFY_CLIENT_ID       = Client ID copied from Spotify
SPOTIFY_CLIENT_SECRET   = Client Secret copied from Spotify
KV_REST_API_URL         = supplied by Upstash Redis
KV_REST_API_TOKEN       = supplied by Upstash Redis
```

Optionally add:

```text
APP_ORIGIN     = https://your-project.vercel.app
SESSION_SECRET = a long random string, e.g. output of `openssl rand -base64 32`
```

`SESSION_SECRET` is the key used to encrypt the session cookie. If it is omitted, a key is derived from `SPOTIFY_CLIENT_SECRET`. Changing either value logs out every paired device, which must then pair again.

`APP_ORIGIN` is useful when using a custom domain. Do not include a trailing slash. If it is omitted, the application derives the origin from the incoming request host.

`SPOTIFY_CLIENT_SECRET`, `SESSION_SECRET`, and the Redis token are server-only variables. Do not prefix them with `NEXT_PUBLIC_`.

Vercel documentation: [Environment Variables](https://vercel.com/docs/environment-variables)

### 6. Add the Spotify Redirect URI

Using the production URL from Vercel, construct:

```text
https://your-project.vercel.app/api/auth/callback
```

In the Spotify Developer Dashboard:

1. Open your Spotify app.
2. Select **Edit Settings**.
3. Find **Redirect URIs**.
4. Add the exact callback URL.
5. Select **Add** if required.
6. Select **Save**.

The redirect URI must match exactly, including `https`, the Vercel hostname, `/api/auth/callback`, capitalization, and trailing slash behavior.

Spotify documentation: [Redirect URIs](https://developer.spotify.com/documentation/web-api/concepts/redirect_uri)

### 7. Redeploy after configuring variables

Environment-variable changes apply only to new deployments. In Vercel, open **Deployments**, select the latest deployment’s menu, and choose **Redeploy**.

Alternatively, push a new commit to the production branch of your fork.

### 8. Test login and pairing

Open the Vercel production URL in normal Safari or another browser and select **Login to Spotify and get pairing code**. Authorize the requested scopes:

- `user-read-currently-playing`
- `user-read-playback-state`
- `user-modify-playback-state`
- `user-read-recently-played` (used by the badge when nothing is currently playing)

After authorization, the callback page displays a pairing code. Open the same Vercel URL in Safari on the iPad, select **Add to Home Screen**, and open the new icon. In the fullscreen app select **Enter pairing code**, enter the code, and confirm.

You can complete the login on a phone or computer, then enter the resulting code on the iPad.

## GitHub README last-played badge

After pairing the app, select **Create GitHub README Badge** in the regular player. The badge URL is based on your Spotify account ID, so it is the same every time. The app displays Markdown similar to:

```markdown
[![Last played on Spotify](https://your-project.vercel.app/api/badge/<your-spotify-user-id>.svg)](https://your-project.vercel.app/)
```

You only need to add this to your GitHub profile once. When you log in to Spotify and pair again later, the existing badge is automatically updated with the new authorization, so the URL keeps working. Selecting the button again simply shows the same URL. A badge only exists for accounts that have logged in and selected **Create GitHub README Badge**; any other account ID returns 404. The Spotify account ID (shown in your Spotify profile link, `open.spotify.com/user/<id>`) is used rather than your email address, which is never requested or exposed.

Copy that Markdown into a GitHub profile `README.md`. The SVG displays the track currently playing on the account, or the most recently played track when nothing is playing, including album artwork, song title, and artist. For each badge request, the server asks Spotify directly (`GET /v1/me/player/currently-playing`, falling back to `GET /v1/me/player/recently-played?limit=1`) and selects `album.images[0].url`, the highest-resolution artwork returned by Spotify. It then downloads and embeds the artwork inside the SVG so GitHub does not need to load a remote image nested inside the badge. The badge is a public image URL: anyone who can see the README source can request it.

The badge lifecycle is: **Create GitHub README Badge** stores a `badge:<spotify-user-id>` record in Redis together with the Spotify refresh token from the paired session (pairing again updates that record); GitHub requests `/api/badge/<key>.svg` when rendering the profile README; the badge endpoint reads that one Redis record, refreshes a Spotify access token, looks up the current or most recent track, embeds the album image, and returns an SVG. The response is cached by Vercel's CDN for five minutes, so each badge costs at most one Redis read per five minutes regardless of how often it is viewed.

The badge works independently of the iPad app: it reflects Spotify directly, even while the app is closed. GitHub and image proxies may cache the image, so changes can appear with a delay of several minutes. Badges created before the recently-played scope was added fall back to showing only the currently playing track until you log in to Spotify again and create a new badge.

The badge URL is a viewing URL, not a playback-control credential. Because it is based on your Spotify account ID, anyone who knows or guesses that ID can view your badge once it has been created. It does not expose Spotify access tokens, refresh tokens, Redis credentials, or the private session cookie. The badge record expires one year after the last login or badge creation. Badges created before account-based URLs were introduced (random keys) keep working until they expire. Disconnecting the iPad does not disable an existing badge; to stop a badge, revoke this app in your Spotify account settings (or delete the `badge:<key>` record in Redis).

## Redis usage

Redis (Upstash) is only used where state must be shared between separate browsers or requests:

| Key / use | When | Commands |
| --- | --- | --- |
| `pair:<code>` | Spotify login → pairing on the iPad | ~3 per login (SET, GET, DEL) plus 1–2 to refresh an existing badge, expires after 10 minutes |
| `rate:<bucket>:<ip>` | login, OAuth callback, pairing, badge creation | 1–2 per request on those rare endpoints |
| `badge:<spotify-user-id>` | creating and rendering a badge | 1 SET on creation, at most 1 GET per badge per 5 minutes |
| `reccobeats-profile:v1:<track-id>:<isrc>:<duration>` | Winamp feature lookup, including tracks without ISRC | GET on server lookup; SET on a match (7 days) or confirmed miss (1 hour) |
| `acousticbrainz-profile:v1:<isrc>:<duration>` | fallback after ReccoBeats cannot supply features | GET on fallback; SET on a match (7 days) or confirmed miss (1 hour) |
| `rate:reccobeats-song-features`, `rate:musicbrainz-song-features` | shared upstream lookup reservations | INCR and, for a new reservation, EXPIRE; 2-second windows |
| `rate:reccobeats-cooldown` | respecting provider `Retry-After` across tracks and instances | GET before uncached ReccoBeats lookup; SET with expiry when a cooldown is received |

Playback polling, playback commands, and searches use **zero** Redis commands after any one-time legacy-session migration. An always-on regular dashboard therefore does not consume Redis commands for polling. Winamp adds the feature-cache and limiter operations above when requesting a track profile; repeat renders use the browser's bounded memory cache. A badge viewed constantly costs approximately 9,000 Redis reads/month at a five-minute cache interval, excluding creation, authorization refresh and migrations.

Sessions created by older versions (a random ID stored in Redis as `session:<id>`) are transparently converted to encrypted cookies on the next request, so existing paired iPads keep working. Existing badges are likewise upgraded on their first render; the old `session:` and `last:` keys expire on their own.

## Features

The dashboard provides:

- current album artwork,
- track title,
- artist and album,
- current playback state,
- play/pause,
- previous track,
- next track,
- a playback timeline showing elapsed and total track time,
- adaptive currently-playing checks, normally every 15–30 seconds,
- a custom SVG last-played card for GitHub profile READMEs,
- Minimalist View with centered album artwork and track text,
- Search Artist to start artist radio playback for any artist,
- Search Playlist to find Spotify playlists and start a selected playlist,
- Winamp Mode, a Winamp 2.x-style remote control with a playback-driven visualizer.

The regular player also has a **Minimalist View** button. Minimalist View centers the album cover on the screen and places the artist and song name directly below it, hiding the other controls and interface elements. Tap the album cover to open the **Exit minimalist view?** confirmation. Select **yes** to return to the regular player or **no** to continue viewing the minimalist display.

The **Search Artist** button opens a search dialog. Enter an artist name and select **Search** to see matching Spotify artists, then select an artist to start playback of that artist's catalog (Spotify's equivalent of "artist radio") on the currently active device.

The **Winamp Mode** button opens a Winamp 2.x-style remote control for the same Spotify session. It is plain ES5 and bitmap sprites (no Webamp bundle, no build step), so it runs on the iPad 2 with Safari on iOS 9.3.6. The mode is remembered on the device until you exit it with **Exit** in the main menu or the main window's close/minimize buttons.

iPad2Spotify is a remote: Spotify plays the audio on another device, and the Spotify Web API only provides playback state and commands, not the audio stream. Winamp Mode is designed around that rather than imitating a local player:

- **Main window** — elapsed time (tap for remaining time), play/pause/stop indicator, a scrolling title marquee, position bar and the transport buttons. Previous/Play/Pause/Next send Spotify commands; Pause toggles like Winamp's, and Stop pauses Spotify because Spotify has no stop. Eject opens the artist/playlist search. Volume, balance, shuffle and repeat are shown but not controllable, since the command API does not include them.
- **Visualizer** — the analyzer (tap to cycle analyzer, oscilloscope and off) and the Milkdrop window use deterministic generated bands. Free ReccoBeats descriptors supply tempo, key, energy, loudness and danceability first; AcousticBrainz archived descriptors are the fallback. Vercel compiles compact drum patterns, tonal weights and smoothly changing intensity/bass/brightness envelopes from these descriptors. A temporary manual BPM can override the current track's visual tempo. Otherwise, the track ID supplies a repeatable generated profile. It animates while playing, freezes when paused, and fades out when nothing is playing. These bands are not a measured live spectrum, and a BPM grid does not identify the recording's actual beat offsets or tempo changes.
- **Equalizer** — ten bands plus preamp, ON, AUTO (a deterministic preset per track) and PRESETS (Winamp's built-in presets). The EQ shapes the visualizers only; it cannot change Spotify's sound. Settings are saved on the device.
- **Playlist** — the tracks seen during this session, newest last, with the current track highlighted. It is a history, not Spotify's queue.
- **Milkdrop** — toggle with the clutter bar's **V** button or the window's close button. It uses WebGL when available and a 2D canvas otherwise, rendering at about 30 fps while playing and not at all while paused or hidden.

**Audio Analysis unavailable (HTTP 403):** The optional legacy [Audio Analysis endpoint](https://developer.spotify.com/documentation/web-api/reference/get-audio-analysis) is deprecated. Spotify [restricted both Audio Analysis and Audio Features on November 27, 2024](https://developer.spotify.com/blog/2024-11-27-changes-to-the-web-api) for new apps and development-mode apps without a pending extension request; existing extended-mode apps already using these endpoints were exempted. Check the app's access mode in the Spotify Developer Dashboard. A status-only 403 is consistent with this restriction but does not identify the exact denial reason. Upgrading the user's subscription, adding playback scopes, or pairing again does not grant endpoint access. The legacy API preserves the 403 and provides an explanation when Spotify omits one, rather than retrying the similarly restricted Audio Features endpoint or returning synthetic data as real analysis.

#### Free song-data alternatives for OldMilk

The default player no longer automatically requests Spotify Audio Analysis. The legacy endpoint and analysis bridge remain available for integrations with eligible access.

| Alternative | What it provides | Limitations |
| --- | --- | --- |
| [ReccoBeats](https://reccobeats.com/docs/apis/get-track-audio-features) | Spotify-ID lookup and song-level tempo, energy, loudness, danceability and key | [Free for personal and commercial projects](https://reccobeats.com/docs/documentation/terms-of-service), no API key. Coverage and uptime are not guaranteed; internally configured rate limits |
| [MusicBrainz](https://musicbrainz.org/doc/MusicBrainz_API) + [AcousticBrainz](https://musicbrainz.org/doc/AcousticBrainz) | Free recording matching by ISRC and public-domain rhythm, tonal and loudness descriptors | No API keys; MusicBrainz API is free for non-commercial use. Archive collection stopped in 2022, so coverage is incomplete |
| [Essentia](https://essentia.upf.edu/streaming_extractor_music.html) or Web Audio on user-owned audio | Measured features and potentially frame-level spectrum/beat positions | Requires legally obtained audio; this remote cannot access Spotify's audio stream; extra processing/infrastructure |
| Manual per-song BPM | A known tempo supplied by the user, works for every track without a lookup | User must know the BPM; does not provide a measured spectrum or beat offsets |
| Local generated profile | No key, network dependency or additional cost; repeatable song-specific visuals | Generated tempo and bands are not musical measurements |

**Implemented: ReccoBeats first → MusicBrainz/AcousticBrainz fallback → temporary manual BPM/generated visuals.** No paid provider, credits or new API keys are used. Redeploy and reload the player to enable the lookup. ReccoBeats maps the Spotify track ID to its own recording ID, then returns audio features. Matching requires the exact Spotify link, matching ISRC when available, and a recording duration within five seconds. It works even when Spotify supplies no ISRC. Missing, invalid or unavailable ReccoBeats data falls back to MusicBrainz ISRC matching and the [AcousticBrainz archive API](https://acousticbrainz.readthedocs.io/api.html). Only public Spotify track IDs, ISRCs and recording IDs are sent to those services, not Spotify credentials, session cookies or user information. No audio is downloaded. Ambiguous matches and recordings whose duration differs by more than five seconds are rejected instead of guessed.

Requests occur only while Winamp is active. Up to 20 profiles are retained in browser memory. Separate Redis caches retain successful provider descriptors for seven days and missing matches for one hour; outages are not cached as missing songs. Shared limiters permit at most one ReccoBeats track lookup (up to two requests) per two seconds and one MusicBrainz request per two seconds across serverless instances. ReccoBeats `Retry-After` also establishes a shared cooldown, during which AcousticBrainz can still serve tracks. Cache or limiter failures do not trigger uncontrolled upstream requests. If both providers fail with a busy/temporarily unavailable response, the browser retries once, respecting `Retry-After`, only while the same song remains active in Winamp. Each upstream request times out after six seconds, keeping the four-request fallback chain within the browser's 30-second timeout before local cache overhead. The route requires a paired session. Provider misses, failures and invalid data retain generated visuals with a visible reason.

For songs without provider data, open the Winamp main menu → **Options → Set visual tempo...** and enter a BPM between 20 and 300. The override applies only to the current track, survives pauses and later provider responses, and only affects visuals. It is never saved to device storage and resets when the track changes, Spotify reports no active track, or the page reloads. **Use automatic visual tempo** clears it immediately. Previously saved BPM overrides are removed from Winamp settings when the player loads them; other settings are preserved.

The Milkdrop window labels its source: **ReccoBeats ... BPM - generated bands**, **AcousticBrainz ... BPM - generated bands** with the primary-provider fallback reason, **Manual ... BPM - generated bands**, or **Generated visuals** with an availability reason. A validated server-generated plan adds **(server plan)** to the label, including when only generated fallback data is available. Free descriptors and plans shape the same spectrum generator used by both the analyzer and OldMilk's 48-band `setBands` input, including EQ weighting and track-duration fades. ReccoBeats energy and loudness control visual intensity; loudness in dB is mapped from -60–0 to a bounded 0–1 visual scale, and its danceability is already 0–1. AcousticBrainz average loudness controls amplitude and onset rate controls activity; key affects tonal placement for either provider. AcousticBrainz's [Essentia danceability](https://essentia.upf.edu/reference/streaming_Danceability.html), usually 0 to approximately 3, is scaled and capped to 0–1 for visual weighting; it is not Spotify's danceability metric.

These alternatives do not remove Spotify's separate [Developer Policy](https://developer.spotify.com/policy) restriction on synchronizing sound recordings with visual media. This integration does not capture, download or analyze Spotify audio, and does not claim accurate beat synchronization; review the policy and obtain any required permissions before distributing a synchronized use case.

The windows start in Winamp's default docked layout (Milkdrop beside them in landscape, below in portrait), scaled to fit the screen. Like in Webamp, every window can be dragged by its title bar or frame: windows snap to each other and to the screen edges, dragging the main window brings the windows docked to it along, and the positions are saved on the device.

The button in the main window's top-left corner opens the main menu:

- **Search artist/playlist...** and toggles for the Equalizer, Playlist Editor and Milkdrop windows.
- **Set background...** — pick a local image to show behind the windows. It is downscaled, stored as a base64 JPEG in `localStorage` on the device and restored next time; **Remove background** clears it. If the image cannot be saved (for example in Private Browsing), it is only used until the page is reloaded.
- **Options** — time elapsed/remaining, visualization mode, per-song visual tempo, and **Reset window positions**.
- **Exit** — leaves Winamp Mode.

Playback controls generally require a Spotify Premium account and an active controllable Spotify device. The dashboard does not play audio itself.

## Vercel endpoints

- `/api/auth/login` — starts Spotify authorization
- `/api/auth/callback` — exchanges the authorization code and creates a pairing code
- `/api/auth/pair` — claims a one-time pairing code
- `/api/auth/logout` — clears the session cookie
- `/api/spotify/currently-playing` — returns playback state (no Redis access)
- `/api/spotify/command` — allowlisted play, pause, next, previous, and play_artist (artist radio) commands
- `/api/spotify/search-artist` — searches Spotify for artists by name
- `/api/spotify/search-playlist` — searches Spotify for playlists without using the session KV/Redis helper
- `/api/spotify/audio-analysis` — optional deprecated analysis proxy for apps with eligible access; not automatically requested by the player
- `/api/vis-map` — ReccoBeats-first feature lookup, MusicBrainz/AcousticBrainz fallback, compact server-generated `visual_plan`, and explicit failure reasons for generated/manual visuals
- `/api/badge/create` — creates or refreshes the account's public badge (`/api/badge/<spotify-user-id>.svg`)
- `/api/badge/<key>.svg` — returns the public GitHub-compatible SVG card

## Public-service notice and hardening

This is an independent hobby project and is **not operated, sponsored, endorsed, or maintained by Spotify**. Spotify is a trademark of Spotify AB. This project uses Spotify’s public Web API under the account holder’s own authorization and is not an official Spotify client.

If you deploy this repository publicly, visitors can use your Vercel deployment and shared Spotify Developer application. They may consume Vercel Function invocations, Redis operations, and Spotify API quota. The included API applies lightweight Redis-backed per-IP limits to login starts, OAuth callbacks, pairing attempts, and badge creation, plus best-effort in-memory per-instance limits to playback polling and playback commands (so that polling never costs Redis commands). Badge requests are protected by CDN caching. These limits reduce casual abuse but are not a complete DDoS or identity system; monitor your Vercel and Redis usage and disable or protect the deployment if it is abused.

The **Disconnect** button calls `/api/auth/logout` and clears the encrypted session cookie. Users should also revoke this app from their Spotify account settings if they want to remove its authorization completely.

A public badge reveals the selected account’s current or most recently played track metadata and album artwork. Do not create a public badge if that listening information should remain private.

Before making a repository public, audit the complete Git history for credentials. Environment variables must remain only in Vercel. If a secret has ever been committed, rotate it even if the file was later deleted.

The deployment includes security hardening headers (Content Security Policy, HSTS, X-Content-Type-Options, X-Frame-Options, and Referrer-Policy) applied via `vercel.json` on static routes and programmatically on API responses. These mitigate XSS, clickjacking, MIME-sniffing, and protocol-downgrade attacks.

## iPad 2 compatibility

The frontend intentionally avoids `fetch`, ES modules, promises, `async`/`await`, `let` and `const`, service workers, Web Crypto requirements, and modern build-tool dependencies.

It uses ES5 JavaScript, `XMLHttpRequest`, old Safari-safe markup, and iOS Home Screen metadata. Vercel Functions run server-side and are independent of the iPad’s old JavaScript engine.

The Home Screen icon (`apple-touch-icon`, 76 px for iPad 2 up to 180 px) and favicon are generated by `python3 scripts/build-icons.py` (needs Pillow). If an icon was already added to the Home Screen as a page screenshot, remove it and use **Add to Home Screen** again; iOS only reads the icon when the shortcut is created.

## Development checks

With Node.js installed, run:

```bash
npm test
```

The tests cover provider matching and fallback, compact/deterministic server plans, malformed or stale responses, temporary manual BPM, playback lifecycle, EQ weighting, ES5 compatibility and safe Canvas 2D rendering. WebGL output should also be checked in a browser; the Node tests do not emulate a GPU.

## Limitations

Vercel cannot force interactive Spotify login to remain inside an iOS 9 standalone Home Screen window. The pairing flow is intentional: login takes place in normal Safari or another browser, and the authenticated session is then transferred to the fullscreen app using a one-time code.

Adaptive polling and the hidden-page pause can delay visible updates on the iPad; use **Refresh now** when an immediate check is needed. Badge updates can be delayed by up to five minutes of CDN caching plus GitHub image caching.

GitHub Pages alone cannot safely store the Spotify Client Secret or maintain the shared pairing/session state required by this flow.

## License

MIT.

## Important: shared public deployment versus your own fork

The public URL `https://ipad2spotify.vercel.app/` is a shared deployment operated by the repository owner. It is convenient for trying the app, but it means your Spotify authorization request and OAuth callback pass through that owner’s Vercel Functions. The resulting refresh token is stored in a cookie encrypted with that deployment's secret (and, if you create a badge, in the Redis database connected to that deployment), and playback requests are processed there. The Client Secret is not sent to your browser, but the deployment owner controls the server code, environment configuration, logs, storage account, and future updates.

**No guarantee is made about the safety or availability of Spotify accounts authorized through the shared deployment.** Do not use the shared URL if you are not comfortable trusting its operator with the server-side handling of your Spotify authorization session. This project is an independent hobby project, not operated by Spotify, and the public deployment may change, be disabled, or be abused by third parties.

For better security and control, fork the repository and deploy your own copy to your own Vercel project. With a self-hosted deployment:

- your own Spotify Developer app supplies the Client ID and Client Secret;
- OAuth callbacks go to your Vercel project rather than the shared deployment;
- your own Upstash Redis database stores pairing records and badge mappings;
- your Spotify refresh tokens remain under your Vercel/Redis account and configuration;
- you control source-code changes, environment-variable access, logs, domains, rate limits, and deletion of stored badge records;
- you can revoke or rotate your own Spotify and Redis credentials without affecting other users.

Self-hosting does not remove all risk: Vercel, Upstash, Spotify, GitHub, and your own configuration remain part of the trust chain. It does, however, remove the repository owner’s shared server and storage from the OAuth path and gives you substantially better control over your credentials and data.

For personal use, the recommended setup is to fork the repository, create your own Spotify Developer app, create your own Upstash Redis database, add your own Vercel environment variables, and use your own production URL. Follow the [Fork and deploy your own copy](#fork-and-deploy-your-own-copy) instructions above.
