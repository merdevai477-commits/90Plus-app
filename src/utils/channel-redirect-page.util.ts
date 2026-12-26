function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForScript(value: string): string {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
}

export function renderChannelRedirectHtml(opts: {
  channelName: string;
  targetUrl: string;
}): string {
  const safeName = escapeHtml(opts.channelName);
  const safeHref = escapeHtml(opts.targetUrl);
  const targetJson = safeJsonForScript(opts.targetUrl);

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <meta name="robots" content="noindex,nofollow" />
  <meta name="theme-color" content="#0b0816" />
  <title>90Plus — جاري التحويل</title>
  <link rel="icon" type="image/png" href="/90plus-logo-512.png" />
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Cairo:wght@600;700;800&display=swap" rel="stylesheet" />
  <style>
    *, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      min-height: 100%;
      background: radial-gradient(circle at top, #1f1142 0%, #0b0816 62%, #06040c 100%);
      color: #f8f7fc;
      font-family: 'Cairo', system-ui, -apple-system, sans-serif;
      display: grid;
      place-items: center;
      padding: 20px;
    }
    .card {
      width: 100%;
      max-width: 420px;
      background: rgba(20, 14, 38, 0.88);
      border: 1px solid rgba(168, 85, 247, 0.28);
      border-radius: 28px;
      padding: 32px 24px 28px;
      text-align: center;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.55), 0 0 40px rgba(106, 43, 217, 0.18);
      backdrop-filter: blur(12px);
    }
    .brand {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      margin-bottom: 18px;
    }
    .brand img {
      width: 34px;
      height: 34px;
      border-radius: 10px;
    }
    .brand span {
      font-size: 16px;
      font-weight: 800;
      letter-spacing: 0.08em;
      color: #c4b5fd;
    }
    .channel-pill {
      display: inline-block;
      padding: 6px 16px;
      border-radius: 999px;
      background: rgba(139, 92, 246, 0.16);
      border: 1px solid rgba(167, 139, 250, 0.35);
      color: #e9d5ff;
      font-size: 14px;
      font-weight: 700;
      margin-bottom: 22px;
      direction: ltr;
    }
    .ring-wrap {
      position: relative;
      width: 132px;
      height: 132px;
      margin: 0 auto 22px;
      display: grid;
      place-items: center;
    }
    .ring-wrap svg {
      position: absolute;
      inset: 0;
      width: 100%;
      height: 100%;
      transform: rotate(-90deg);
    }
    .ring-track {
      fill: none;
      stroke: rgba(255, 255, 255, 0.09);
      stroke-width: 8;
    }
    .ring-progress {
      fill: none;
      stroke: url(#ringGrad);
      stroke-width: 8;
      stroke-linecap: round;
      stroke-dasharray: 339.292;
      stroke-dashoffset: 0;
      transition: stroke-dashoffset 0.9s linear;
    }
    .count {
      font-size: 48px;
      font-weight: 800;
      line-height: 1;
      color: #ffffff;
      font-variant-numeric: tabular-nums;
    }
    h1 {
      font-size: 22px;
      font-weight: 800;
      margin-bottom: 8px;
      color: #ffffff;
    }
    .subtitle {
      font-size: 14px;
      color: #b4acc8;
      line-height: 1.7;
      margin-bottom: 22px;
    }
    .cta {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 100%;
      padding: 13px 18px;
      border-radius: 16px;
      background: linear-gradient(135deg, #8b5cf6 0%, #6a2bd9 100%);
      color: #ffffff;
      font-size: 15px;
      font-weight: 800;
      text-decoration: none;
      opacity: 0.45;
      pointer-events: none;
      transition: opacity 0.2s ease, transform 0.15s ease;
    }
    .cta.ready {
      opacity: 1;
      pointer-events: auto;
    }
    .cta.ready:active {
      transform: scale(0.98);
    }
  </style>
</head>
<body>
  <main class="card">
    <div class="brand">
      <img src="/90plus-logo-512.png" alt="90Plus" />
      <span>90PLUS</span>
    </div>
    <div>
      <div class="channel-pill">${safeName}</div>
    </div>
    <div class="ring-wrap" aria-live="polite">
      <svg viewBox="0 0 120 120" aria-hidden="true">
        <defs>
          <linearGradient id="ringGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stop-color="#c084fc" />
            <stop offset="100%" stop-color="#6a2bd9" />
          </linearGradient>
        </defs>
        <circle class="ring-track" cx="60" cy="60" r="54" />
        <circle id="ring" class="ring-progress" cx="60" cy="60" r="54" />
      </svg>
      <div id="count" class="count">5</div>
    </div>
    <h1 id="status-title">جاري تحويلك...</h1>
    <p id="status-sub" class="subtitle">سيتم نقلك تلقائياً إلى رابط القناة خلال <strong id="sec-label">5</strong> ثوانٍ</p>
    <a id="go-btn" class="cta" href="${safeHref}" rel="noopener noreferrer">الانتقال الآن</a>
  </main>

  <script>
    (function () {
      var targetUrl = ${targetJson};
      var total = 5;
      var current = total;
      var circumference = 339.292;
      var countEl = document.getElementById('count');
      var secEl = document.getElementById('sec-label');
      var ringEl = document.getElementById('ring');
      var titleEl = document.getElementById('status-title');
      var subEl = document.getElementById('status-sub');
      var btnEl = document.getElementById('go-btn');

      function updateRing(step) {
        var progress = (total - step) / total;
        ringEl.style.strokeDashoffset = String(circumference * progress);
      }

      updateRing(current);

      var timer = setInterval(function () {
        current -= 1;
        if (current >= 1) {
          countEl.textContent = String(current);
          secEl.textContent = String(current);
          updateRing(current);
          return;
        }
        clearInterval(timer);
        countEl.textContent = '1';
        ringEl.style.strokeDashoffset = String(circumference);
        titleEl.textContent = 'جاري التحويل الآن...';
        subEl.textContent = 'إذا لم يتم التحويل تلقائياً اضغط على الزر بالأسفل';
        btnEl.classList.add('ready');
        try {
          window.location.replace(targetUrl);
        } catch (e) {
          window.location.href = targetUrl;
        }
      }, 1000);
    })();
  </script>
</body>
</html>`;
}

export function renderChannelUnavailableHtml(channelName?: string | null): string {
  const safeName = channelName ? escapeHtml(channelName) : '';
  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex,nofollow" />
  <title>90Plus — الرابط غير متاح</title>
  <link rel="icon" type="image/png" href="/90plus-logo-512.png" />
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      min-height: 100%;
      background: #0b0816;
      color: #f8f7fc;
      font-family: system-ui, -apple-system, sans-serif;
      display: grid;
      place-items: center;
      padding: 20px;
    }
    .card {
      max-width: 400px;
      width: 100%;
      background: rgba(20, 14, 38, 0.9);
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 24px;
      padding: 28px 24px;
      text-align: center;
    }
    h1 { font-size: 20px; margin-bottom: 10px; }
    p { font-size: 14px; color: #b4acc8; line-height: 1.7; }
  </style>
</head>
<body>
  <main class="card">
    <h1>الرابط غير متاح حالياً</h1>
    <p>${safeName ? `لا يوجد رابط مفعل لقناة ${safeName} في الوقت الحالي.` : 'لا يوجد رابط مفعل لهذه القناة في الوقت الحالي.'}</p>
  </main>
</body>
</html>`;
}
