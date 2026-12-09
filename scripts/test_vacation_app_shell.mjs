import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { purchaseEmail } from '../src/vacation/email.mjs';
import { collaboratorSeatJoinEvent } from '../src/vacation/collaborator-app-seat.mjs';

const page = await readFile(new URL('../vacation-app.html', import.meta.url), 'utf8') + await readFile(new URL('../public/chat-composer/chat-composer.js', import.meta.url), 'utf8') + await readFile(new URL('../public/chat-composer/chat-composer.css', import.meta.url), 'utf8');
assert.match(page, /Vacay Keepsake App/);
assert.match(page, /id="splitter"/);
assert.match(page, /class="trip-list"/);
assert.match(page, /type="file"/);
assert.match(page, /tsVacationAppChrome\.bindVoice/);
assert.match(page, /bindSitePaneLoadWatch/);
assert.match(page, /site-pane-retry-control/);
const vacationAppChrome = await readFile(new URL('../public/vacation-app-request.js', import.meta.url), 'utf8');
assert.match(vacationAppChrome, /Still loading\\u2026 Tap to retry/);
assert.match(vacationAppChrome, /const timeoutMs = 15000/);
assert.match(vacationAppChrome, /data-site-pane-retry/);
assert.match(vacationAppChrome, /bindSitePaneLoadWatch/);
const vacationAppRequest = await readFile(new URL('../public/vacation-app-request.js', import.meta.url), 'utf8');
assert.match(vacationAppRequest, /SpeechRecognition|webkitSpeechRecognition/);
assert.match(page, /\/api\/vacation-itinerary\?app=1&session=/);
assert.match(page, /<iframe title=/);
assert.match(page, /state\.turns/);
assert.match(page, /browserTranscription/);
assert.match(page, /MAX_INLINE_FILE_BYTES/);
assert.match(page, /FileReader/);
assert.match(page, /\/brand\/vk-icon\.svg/);
assert.match(page, /aria-label="Vacay Keepsake"/);
assert.match(page, /data-trip-switcher="1"/);
assert.match(page, /function embedSiteUrl/);
assert.match(page, /searchParams\.set\('embed', '1'\)/);
assert.match(page, /vk-app-brand/);
const sharedApp = await readFile(new URL('../shared-app.html', import.meta.url), 'utf8');
assert.match(sharedApp, /html\[data-ts-embed\][\s\S]*\[data-trip-switcher-root\]/);
assert.match(page, /function vacationSelector/);
assert.match(page, /trips\.length < 2/);
assert.doesNotMatch(page, /id="collaboratorInviteForm"/);
assert.doesNotMatch(page, /collaboratorInviteOpen/);
assert.doesNotMatch(page, /class="collaborator-invite"/);
assert.doesNotMatch(page, /Invite collaborator/);
assert.match(page, /vacation-app-request\.js/);
assert.doesNotMatch(page, /id="tripLabel"/);
assert.doesNotMatch(page, /no vacations yet/);
assert.doesNotMatch(page, /TimeSyncher Vacation Setup/i);
assert.doesNotMatch(page, /data-screen="itinerary"/);
assert.doesNotMatch(page, /data-screen="thing"/);
assert.doesNotMatch(page, /aria-label="Vacation path"/);
assert.match(page, /workspace\.chat-only/);
assert.match(page, /tripHasBuiltItinerary/);
assert.match(page, /realSiteUrl/);
assert.doesNotMatch(page, /class="mark"[^>]*>TS</);
assert.match(page, /id="attachButton"[\s\S]*id="messageText"[\s\S]*id="voiceButton"[\s\S]*id="sendButton"/);
assert.match(page, /id="sendButton"[^>]*type="submit"[^>]*aria-label="\$\{esc\(o\.sendLabel\)\}"/);
assert.match(page, /sendLabel: 'Send'/);
assert.doesNotMatch(page, /class="path-nav"/);
assert.doesNotMatch(page, /id="tripMenu"/);
assert.doesNotMatch(page, /title="Voice mode"/);
assert.match(page, /id="eulaScreen"/);
assert.match(page, /id="eulaAgreeButton"/);
assert.match(page, />Agree</);
assert.match(page, /eula\?action=accept/);
assert.match(page, /state\.eula\?\.accepted !== true/);

const api = await readFile(new URL('../routes/vacation-itinerary.mjs', import.meta.url), 'utf8');
const queueApi = await readFile(new URL('../routes/vacation-app-chat-queue.mjs', import.meta.url), 'utf8');
const queuePersist = await readFile(new URL('../src/vacation/vacation-app-queue-persist.mjs', import.meta.url), 'utf8');
assert.match(api, /handleVacationApp/);
assert.match(api, /loadVacationAppTrips/);
assert.match(api, /loadVacationAppTurns/);
assert.match(api, /queueVacationAppTurn/);
assert.match(api, /vacation-app/);
assert.match(api, /vacation-app-chat-queue\.mjs/);
assert.match(queuePersist, /insert into worker_jobs/);
assert.match(queueApi, /transcript_turns/);
assert.match(queueApi, /applyLiveAppReplyFailureToPayload/);
assert.doesNotMatch(queueApi, /delete from transcript_turns where id = \$\{turnRows\[0\]\.id\}/);
assert.match(queueApi, /classifyVacationAppCustomerTurnTag/);
assert.match(api, /publicTripUrl/);
assert.match(api, /builtVacationSiteUrl/);
assert.match(queueApi, /contentDataUrl/);
assert.match(api, /vacationAppEula/);
assert.match(api, /eula,/);
assert.match(queueApi, /produceLiveAppReply/);
assert.match(queueApi, /liveTranscript/);
assert.match(queueApi, /jevStamp/);
assert.match(page, /data\.reply/);
assert.match(page, /voiceArmed/);
assert.doesNotMatch(page, /Got it\. I saved that/);
assert.doesNotMatch(page, /Your website is not built yet/);
assert.doesNotMatch(page, /I can update this vacation from here/);
assert.doesNotMatch(page, /Tell me the trip basics/);
assert.match(api, /seat-join/);
assert.match(api, /collaboratorSeatJoinEvent/);
assert.doesNotMatch(api, /seatJoinCustomerText/);
assert.doesNotMatch(page, /seatJoinCustomerText/);
const joined = collaboratorSeatJoinEvent({
  displayName: 'A Collaborator',
  payer: 'owner',
  role: 'collaborator',
  inviteId: 'invite-1',
  ownerCustomerId: 'owner-1',
  ownerTripId: 'trip-1',
});
assert.equal(joined.speaker, 'system');
assert.equal(joined.direction, 'system');
assert.equal(joined.body, '');
assert.equal(joined.payload.event, 'collaborator_seat_join');
assert.equal(joined.payload.source, 'collaborator_seat_join');
assert.equal(joined.payload.seat.displayName, 'A Collaborator');
assert.equal(joined.payload.seat.payer, 'owner');
assert.doesNotMatch(JSON.stringify(joined), /Big Island|Kailua-Kona|Kimberly|Tyler|Lauren|Craig|Vegas|Waikiki|EULA terms|clicked join|coupon/i);
assert.match(page, /action: 'seat-join'/);
assert.match(page, /speaker !== 'system'/);
const acceptEula = page.slice(page.indexOf('async function acceptEula'), page.indexOf('function renderApp'));
assert.match(acceptEula, /status !== 'joined'/);
assert.match(acceptEula, /already_joined/);
assert.doesNotMatch(acceptEula, /finish-rewrite/);
assert.match(api, /ensureOnboardingOpener/);
assert.match(api, /renderOnboardingWelcome/);
assert.doesNotMatch(api, /produceOnboardingOpener/);
assert.doesNotMatch(api, /onboardingOpenerText/);
assert.doesNotMatch(api, /FIXED_OPENER_REASON/);

const vite = await readFile(new URL('../vite.config.mjs', import.meta.url), 'utf8');
assert.match(vite, /vacationApp/);
assert.match(vite, /vacation-app\.html/);

const onboarding = await readFile(new URL('../src/vacation/onboarding.mjs', import.meta.url), 'utf8');
assert.match(onboarding, /vacationAppLink/);
assert.match(onboarding, /in_app_text_voice_and_file_intake/);

const orderSuccess = await readFile(new URL('../order-success.html', import.meta.url), 'utf8');
assert.match(orderSuccess, /Purchase confirmed/);
assert.match(orderSuccess, /Your Vacay Keepsake purchase is confirmed\./);
assert.match(orderSuccess, /Check your email and click the link in that email/i);
assert.match(orderSuccess, /purchase_email_ack/);
assert.match(orderSuccess, /id="openApp"/);
assert.match(orderSuccess, /id="purchaseLink"/);
assert.doesNotMatch(orderSuccess, /Open TimeSyncher Vacation/);
assert.doesNotMatch(orderSuccess, /id="acceptEula"/);
assert.doesNotMatch(orderSuccess, /\/accept\//);
assert.doesNotMatch(orderSuccess, /telegram|telegraph/i);

const confirmed = purchaseEmail({
  contact: { firstName: 'Alex' },
  sessionToken: 'app-session-token',
  env: { TIMESYNCHER_SITE_BASE_URL: 'https://vacation-staging.timesyncher.com' },
});
assert.equal(
  confirmed.launchUrl,
  'https://vacation-staging.timesyncher.com/vacation-app.html?session=app-session-token',
);
assert.match(confirmed.textBody, /Open Vacay Keepsake: https:\/\/vacation-staging\.timesyncher\.com\/vacation-app\.html\?session=app-session-token/);
assert.match(confirmed.htmlBody, /href="https:\/\/vacation-staging\.timesyncher\.com\/vacation-app\.html\?session=app-session-token"/);
assert.doesNotMatch(`${confirmed.launchUrl}\n${confirmed.textBody}\n${confirmed.htmlBody}`, /\/shared\/intake-/);
assert.doesNotMatch(`${confirmed.subject}\n${confirmed.textBody}\n${confirmed.htmlBody}`, /order-success|\/accept\/|telegram|telegraph/i);

const orderTest = await readFile(new URL('../order-test.html', import.meta.url), 'utf8');
const orderCouponJs = await readFile(new URL('../public/order-test-coupon-checkout.js', import.meta.url), 'utf8');
assert.match(`${orderTest}\n${orderCouponJs}`, /\/api\/checkout-coupon/);
assert.doesNotMatch(orderTest, /fetch\('\/api\/create-payment-intent'[\s\S]{0,400}Redeeming coupon/);

console.log('vacation app shell regression passed');
