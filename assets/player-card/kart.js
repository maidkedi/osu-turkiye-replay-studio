// Oyuncu kartı (Hasan'ın tasarımı): veriyi karta yerleştirir, grafiği çizer ve animasyonu
// ZAMANA GÖRE kontrol edilebilir yapar.
//
// @osu-render/player-card (packages/player-card) ile sözleşme (sayfanın dışarıya açtığı şeyler):
//   window.KART_VERISI         -> render sayfa yüklenmeden ÖNCE koyar. Yoksa ornek-veri.js'teki örnek.
//   window.KART_SURE           -> (isteğe bağlı) kartın süresi; yoksa 5 sn
//   window.SURE                -> animasyonun toplam süresi (saniye)
//   window.KAPAK_ANI           -> thumbnail için hangi saniyenin karesi alınacak
//   window.seekTo(t)           -> her şeyi t. saniyedeki haline getirir (async)
//   window.arkaPlanAyarla(cfg) -> arka planı (oynanış kareleri veya video) ayarlar
//   window.oynat()             -> önizleme: animasyonu gerçek zamanlı döngüde oynatır
//   window.hazir = true        -> kurulum bitti sinyali
//
// Tarayıcıda doğrudan açınca (render olmadan) animasyon kendiliğinden döngüde oynar.
// Tasarım üstünde çalışırken bir anda dondurmak için: kart.html?t=3.6

(async () => {
  const veri = window.KART_VERISI;
  if (!veri) return;   // veri yoksa HTML'deki örnek yazılar kalır

  // Gömülü yazı tipi (Metropolis) yüklenmeden düzen ölçülmesin: rozet satırının genişliği
  // oyuncu adının genişliğine bağlı. Tarayıcı yazı tiplerini ancak kullanıldıklarında yükler,
  // bu yüzden document.fonts.ready yetmez; açıkça yükletiyoruz. Yüklenemezse yedek fontla devam.
  await Promise.all([400, 500, 600, 700].map((w) => document.fonts.load(`${w} 26px Metropolis`))).catch(() => {});

  // Kartın süresi ayarlanabilir (3-15 sn). Bütün zamanlamalar aşağıda 5 sn'lik kart için yazılı;
  // zaman() onları gerçek süreye çevirir:
  //  - Süre 5'ten UZUNSA giriş aynı hızda kalır, kart ekranda daha uzun durur, çıkış sona kayar.
  //  - Süre 5'ten KISAYSA her şey orantılı hızlanır (giriş animasyonu bitmeden kart gitmesin diye).
  const SURE = Math.min(15, Math.max(3, Number(window.KART_SURE) || 5));
  const k = Math.min(1, SURE / 5);
  const CIKIS_BASI = 4.3;   // 5 sn'lik kartta çıkış animasyonunun başladığı an
  const zaman = (t) => (t < CIKIS_BASI ? t * k : SURE - (5 - t) * k);
  window.SURE = SURE;
  window.KAPAK_ANI = zaman(3.6);   // her şeyin göründüğü, çıkışın başlamadığı an

  const o = veri.oyuncu;
  const $ = (secici) => document.querySelector(secici);
  const $$ = (secici) => [...document.querySelectorAll(secici)];

  // 1234567 -> "1.234.567" (Türkçe binlik ayracı nokta)
  const bicimle = (n) => Math.round(n).toLocaleString("tr-TR");
  // Sırası olmayan (aktif olmayan) oyuncuda API null döndürür; "#0" yazmak yanlış olur.
  const sira = (n) => (n == null ? "—" : "#" + bicimle(n));

  // ---------------------------------------------------------------------------
  // 1) Yazılar, resimler
  // ---------------------------------------------------------------------------
  $(".player-name").textContent = o.ad;
  // Render internete bağımlı olmasın: avatar yoksa projenin kendi yer tutucusu.
  $(".player-avatar").src = o.avatar || "./varsayilan-avatar.svg";
  $(".country-rank-container p").textContent = sira(o.ulkeSirasi);
  $(".global-rank-container p").textContent = sira(o.globalSira);
  // pp, süre ve oyun sayısı animasyonda 0'dan sayarak gelir (sayaclariGuncelle). Burada son
  // halleri yazılıyor: animasyon çalışmasa bile doğru değer görünsün.
  $(".total-pp").textContent = bicimle(o.pp) + " pp";
  $(".play-time").textContent = bicimle(o.oynamaSuresiSaat) + " sa";
  $(".play-count").textContent = bicimle(o.oyunSayisi);

  // Rozetler: resmi olan <img>, olmayan (veri eksik) renkli bir kutu. Hiç yoksa kutu boş kalır,
  // CSS'teki .badges:empty onu gizler.
  //
  // Sığdırma: rozet satırının genişliği sınırlı (sol blok ne kadar yer bırakırsa). Rozetler önce
  // küçültülür (86 px'ten en fazla 60 px'e kadar). O da yetmezse sığanlar gösterilir, kalanların
  // sayısı "+N" olarak yazılır. osu! rozetleri en yeniden eskiye sıralı gelir; ilk görünenler en yeniler.
  const rozetler = veri.rozetler ?? [];
  if (rozetler.length) {
    const satir = $(".badges");
    const ARA = 10, TAM = 86, EN_KUCUK = 60, ARTI_GENISLIK = 52;   // "+12" yazısına ayrılan yer
    const yer = $(".top-right").clientWidth;
    let adet = rozetler.length;
    let gen = Math.min(TAM, (yer - ARA * (adet - 1)) / adet);
    if (gen < EN_KUCUK) {
      gen = EN_KUCUK;
      adet = Math.max(1, Math.floor((yer - ARTI_GENISLIK + ARA) / (EN_KUCUK + ARA)));
    }
    for (const r of rozetler.slice(0, adet)) {
      const el = r.resim
        ? Object.assign(document.createElement("img"), { src: r.resim, alt: r.ad ?? "" })
        : Object.assign(document.createElement("span"), { title: r.ad ?? "" });
      el.className = "badge";
      el.style.width = gen + "px";
      // Resim yüklenemezse (dosya silinmiş vb.) kırık resim ve uzun alt yazısı yerine gri kutu.
      if (r.resim) el.onerror = () => el.replaceWith(Object.assign(document.createElement("span"), {
        className: "badge", title: r.ad ?? "", style: `display:inline-block;width:${gen}px;background:#555`,
      }));
      if (!r.resim) Object.assign(el.style, { display: "inline-block", background: r.renk ?? "#555" });
      satir.append(el);
    }
    if (adet < rozetler.length) {
      satir.append(Object.assign(document.createElement("span"), { className: "badge badge-more", textContent: "+" + (rozetler.length - adet) }));
    }
  }

  // Bayrak: render dosyanın var olduğunu kontrol edip tam yolunu verir (o.bayrak).
  // Tarayıcıda doğrudan açınca o yok; uygulamanın assets/flags klasörü (flag-icons, MIT) kullanılır.
  const bayrak = $(".player-country");
  bayrak.alt = o.ulke;
  bayrak.src = o.bayrak || "../flags/" + String(o.ulke).toLowerCase() + ".svg";
  // Dosya yoksa (bilinmeyen ülke kodu) kırık resim simgesi yerine kodu yazı olarak göster.
  bayrak.onerror = () => bayrak.replaceWith(Object.assign(document.createElement("span"), { textContent: o.ulke }));

  // Mod simgesi: projenin kendi basit geometrik çizimleri (viewBox 100x100, dış halka + iç şekil).
  // osu-web'in simgeleri AGPL-3.0 olduğu için kullanılmıyor.
  const HALKA = '<circle cx="50" cy="50" r="44"/>';
  const DOLU = 'fill="currentColor" stroke="none"';
  const MOD_SIMGELERI = {
    osu: HALKA + `<circle cx="50" cy="50" r="18" ${DOLU}/>`,
    taiko: HALKA + '<circle cx="50" cy="50" r="24"/><line x1="50" y1="26" x2="50" y2="74"/>',
    fruits: HALKA + [[50, 32], [34, 60], [66, 60]].map(([cx, cy]) => `<circle cx="${cx}" cy="${cy}" r="9" ${DOLU}/>`).join(""),
    mania: HALKA + [[34, 40, 60], [50, 30, 70], [66, 40, 60]].map(([x, y1, y2]) =>
      `<line x1="${x}" y1="${y1}" x2="${x}" y2="${y2}" stroke-linecap="round"/>`).join(""),
  };
  $(".mode-icon").innerHTML = MOD_SIMGELERI[veri.mod] || MOD_SIMGELERI.osu;

  // ---------------------------------------------------------------------------
  // 2) Grafik: aylık oyun sayısı
  // ---------------------------------------------------------------------------
  const kutu = $(".graph");
  // clientWidth/Height: kutunun CSS boyutu. (getBoundingClientRect ekrandaki boyutu verir;
  // önizlemede sahne küçültüldüğü için grafik yanlış boyutta çizilirdi.)
  const G = kutu.clientWidth, Y = kutu.clientHeight;
  const aylar = [...veri.aylikOyun];
  while (aylar.length < 2) aylar.unshift({ ay: null, sayi: 0 });   // tek noktayla çizgi çizilemez
  const sayilar = aylar.map((a) => a.sayi);
  const gercekEnBuyuk = Math.max(...sayilar);
  const enBuyuk = Math.max(1, gercekEnBuyuk);         // hepsi 0 ise 0'a bölme olmasın
  const ust = 22, alt = 38;                            // üstte boşluk, altta yıl yazıları için yer
  const x = (i) => (i / (sayilar.length - 1)) * G;
  const y = (n) => Y - alt - (n / enBuyuk) * (Y - alt - ust);

  // Tepe noktası: başlık satırına yaz ("Pik: 2.309 · Kas 2025"), grafikte nokta koy.
  const tepeNo = sayilar.indexOf(gercekEnBuyuk);
  const ayAdi = (ay) => new Date(ay + "-01T00:00:00Z").toLocaleString("tr-TR", { month: "short", year: "numeric", timeZone: "UTC" });
  $(".graph-peak").textContent = gercekEnBuyuk > 0
    ? "Pik: " + bicimle(gercekEnBuyuk) + (aylar[tepeNo].ay ? " · " + ayAdi(aylar[tepeNo].ay) : "")
    : "";

  // Yıl etiketleri: her Ocak ayında ince bir çizgi ve yıl. Çok yıl varsa en fazla ~8 etiket.
  const ocaklar = aylar.map((a, i) => [a.ay, i]).filter(([ay]) => ay && ay.endsWith("-01"));
  const adim = Math.ceil(ocaklar.length / 8) || 1;
  const yillar = ocaklar.filter((_, k) => k % adim === 0).map(([ay, i]) => `
      <line x1="${x(i)}" y1="0" x2="${x(i)}" y2="${Y - alt + 6}" stroke="#fff" stroke-opacity=".08" stroke-width="2"/>
      <text x="${x(i) + 8}" y="${Y - 12}" fill="#fff" fill-opacity=".55" font-size="18" font-family="Metropolis, sans-serif">${ay.slice(0, 4)}</text>`).join("");

  // Monoton kübik eğri (Fritsch–Carlson): noktalardan yumuşak geçer ama hiçbir zaman
  // verinin üstüne/altına taşmaz (sıradan yumuşatmada tepe noktalarında "aşma" olur).
  function egri(p) {
    const n = p.length, m = new Array(n), d = [];
    for (let i = 0; i < n - 1; i++) d.push((p[i + 1][1] - p[i][1]) / (p[i + 1][0] - p[i][0]));
    m[0] = d[0]; m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
    for (let i = 0; i < n - 1; i++) {
      if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
      const a = m[i] / d[i], b = m[i + 1] / d[i], h = a * a + b * b;
      if (h > 9) { const t = 3 / Math.sqrt(h); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
    }
    let yol = "M" + p[0][0] + "," + p[0][1];
    for (let i = 0; i < n - 1; i++) {
      const dx = (p[i + 1][0] - p[i][0]) / 3;
      yol += " C" + (p[i][0] + dx) + "," + (p[i][1] + m[i] * dx) + " " +
        (p[i + 1][0] - dx) + "," + (p[i + 1][1] - m[i + 1] * dx) + " " + p[i + 1][0] + "," + p[i + 1][1];
    }
    return yol;
  }
  const cizgi = egri(sayilar.map((n, i) => [x(i), y(n)]));

  // pathLength="1": tarayıcıya "bu çizginin uzunluğu 1'miş gibi davran" deriz. Böylece
  // stroke-dasharray=1 ve stroke-dashoffset 1 -> 0 animasyonu, çizginin gerçek uzunluğunu
  // hesaplamadan "soldan sağa çizilerek gelme" efektini verir.
  kutu.innerHTML = `
    <svg viewBox="0 0 ${G} ${Y}" aria-label="Aylık oyun sayısı">
      <defs>
        <linearGradient id="alan-renk" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stop-color="#fff" stop-opacity=".35"/>
          <stop offset="1" stop-color="#fff" stop-opacity="0"/>
        </linearGradient>
      </defs>
      <g class="yillar">${yillar}</g>
      <path class="alan" d="${cizgi} L${G},${Y} L0,${Y} Z" fill="url(#alan-renk)"/>
      <path class="cizgi" d="${cizgi}" fill="none" stroke="#fff" stroke-width="4" stroke-linejoin="round"
        pathLength="1" stroke-dasharray="1"/>
      ${gercekEnBuyuk > 0 ? `<circle class="pik-nokta" cx="${x(tepeNo)}" cy="${y(gercekEnBuyuk)}" r="8" fill="#fff"/>` : ""}
    </svg>`;

  // ---------------------------------------------------------------------------
  // 3) Zaman çizelgesi
  // ---------------------------------------------------------------------------
  // Her animasyon Web Animations API ile kurulur ve hemen DURDURULUR. seekTo(t) hepsinin
  // currentTime'ını t'ye ayarlar: zamanı tarayıcının saati değil biz veririz. Render ne kadar
  // yavaş olursa olsun her kare tam doğru anı gösterir.
  const animasyonlar = [];
  const YUMUSAK = "cubic-bezier(.2,.8,.2,1)";   // hızlı başlayıp yavaşça oturan (girişler)
  const HIZLAN = "cubic-bezier(.5,0,.75,0)";    // yavaş başlayıp hızlanan (çıkış)

  // Bir elemanın bütün hayatı TEK animasyonda: anlar [{ t: saniye, ...css }]. "easing" o andan
  // sonraki geçişe uygulanır. Aynı özelliği iki ayrı animasyon değiştirseydi sonraki öncekini ezerdi.
  function cizelge(el, anlar) {
    if (!el) return;
    const kareler = anlar.map(({ t, ...css }) => ({ ...css, offset: zaman(t) / SURE }));
    // 0. ve son anı açıkça ekle; yoksa tarayıcı boşluğu elemanın CSS değeriyle doldurur ("sıçrama").
    if (kareler[0].offset > 0) kareler.unshift({ ...kareler[0], offset: 0, easing: "linear" });
    if (kareler.at(-1).offset < 1) kareler.push({ ...kareler.at(-1), offset: 1 });
    const a = el.animate(kareler, { duration: SURE * 1000, fill: "both" });
    a.pause();
    animasyonlar.push(a);
  }
  // Basit "belir": t'de görünmez ve biraz kaymış, t+sure'de yerinde.
  const belir = (el, t, kayma, sure = 0.45) => cizelge(el, [
    { t, opacity: 0, transform: kayma, easing: YUMUSAK },
    { t: t + sure, opacity: 1, transform: "none" },
  ]);

  // Oynanışı koyulaştıran katman: kart gelirken kararır, kart giderken açılır.
  cizelge($("#karartma"), [
    { t: 0, opacity: 0, easing: "ease-out" },
    { t: 0.6, opacity: 1 },
    { t: 4.45, opacity: 1, easing: "ease-in" },
    { t: 5.0, opacity: 0 },
  ]);

  // Kartın kendisi. Opaklık doğrudan buzlu cam elemanında: backdrop-filter'lı elemanın ATASININ
  // opaklığı değişirse tarayıcı bulanıklığı kapatıyor (uyarlayıcıda yaşadığımız sorun).
  cizelge($(".card-itself"), [
    { t: 0.2, opacity: 0, transform: "translateY(40px) scale(.97)", easing: YUMUSAK },
    { t: 0.9, opacity: 1, transform: "none" },
    { t: 4.3, opacity: 1, transform: "none", easing: HIZLAN },
    { t: 4.75, opacity: 0, transform: "translateY(-24px) scale(.98)" },
  ]);

  // İçerik, kart oturmaya başlarken soldan sağa, yukarıdan aşağı sırayla gelir.
  belir($(".player-avatar-container"), 0.4, "scale(.85)", 0.5);
  belir($(".player-name-container"), 0.5, "translateX(-24px)");
  belir($(".player-country-container"), 0.6, "translateX(-24px)");
  belir($(".global-rank-container"), 0.7, "translateX(-24px)");
  belir($(".total-pp"), 0.55, "translateY(12px)");
  belir($(".stats"), 0.8, "translateY(12px)");
  $$(".badge").forEach((el, i) => belir(el, 1.0 + i * 0.06, "translateY(8px) scale(.8)", 0.4));
  belir($(".graph-title"), 0.9, "translateX(-16px)");
  belir($(".graph"), 0.8, "translateY(16px)", 0.5);

  // Grafik: yıllar belirir, çizgi soldan sağa çizilir, sonra altı dolar, en son tepe noktası.
  cizelge($(".yillar"), [{ t: 1.0, opacity: 0 }, { t: 1.5, opacity: 1 }]);
  cizelge($(".cizgi"), [
    { t: 1.1, strokeDashoffset: 1, easing: "cubic-bezier(.45,0,.25,1)" },
    { t: 2.7, strokeDashoffset: 0 },
  ]);
  cizelge($(".alan"), [{ t: 2.2, opacity: 0 }, { t: 2.9, opacity: 1 }]);
  cizelge($(".pik-nokta"), [
    { t: 2.6, transform: "scale(0)", easing: "cubic-bezier(.3,1.6,.5,1)" },   // hafif "zıplama"
    { t: 3.0, transform: "scale(1)" },
  ]);
  belir($(".graph-peak"), 2.6, "translateX(16px)", 0.4);

  // Sayaçlar: yazının içeriği CSS ile animasyonlanamaz, değeri t'den kendimiz hesaplarız.
  const yavasla = (p) => 1 - Math.pow(1 - p, 3);   // easeOutCubic: hızlı sayar, sona doğru yavaşlar
  const sayaclar = [
    { el: $(".total-pp"), hedef: o.pp, ek: " pp", bas: 0.6, sure: 1.3 },
    { el: $(".play-time"), hedef: o.oynamaSuresiSaat, ek: " sa", bas: 0.9, sure: 1.2 },
    { el: $(".play-count"), hedef: o.oyunSayisi, ek: "", bas: 0.9, sure: 1.4 },
  ];
  function sayaclariGuncelle(t) {
    for (const s of sayaclar) {
      const p = Math.min(1, Math.max(0, (t - zaman(s.bas)) / (s.sure * k)));
      s.el.textContent = bicimle(s.hedef * yavasla(p)) + s.ek;
    }
  }

  // ---------------------------------------------------------------------------
  // 4) Arka plan (oynanış)
  // ---------------------------------------------------------------------------
  const arkaResim = $("#arka-resim");
  const arkaVideo = $("#arka-video");
  let arka = null;

  window.arkaPlanAyarla = (cfg) => {
    arka = cfg;
    if (!cfg) return;
    if (cfg.klasor) arkaResim.style.display = "block";
    if (cfg.video) {
      arkaVideo.src = cfg.video;
      arkaVideo.style.display = "block";
      arkaVideo.play();
    }
  };

  // Render'da arka plan <video> değil, ffmpeg'in önceden çıkardığı kare resimleri: video etiketini
  // tam bir kareye sarmak güvenilir değil, resim ise her zaman tam istediğimiz kare.
  async function arkaKareyiAyarla(t) {
    if (!arka?.klasor) return;
    const no = Math.min(Math.floor(t * arka.fps + 1e-6) + 1, arka.kareSayisi);
    const src = `${arka.klasor}/${String(no).padStart(4, "0")}.jpg`;
    if (arkaResim.getAttribute("src") === src) return;
    arkaResim.src = src;
    await arkaResim.decode();   // resim çizilmeye hazır olmadan ekran görüntüsü alma
  }

  // ---------------------------------------------------------------------------
  // 5) Dışarıya açılan kontrol
  // ---------------------------------------------------------------------------
  window.seekTo = async (t) => {
    for (const a of animasyonlar) a.currentTime = t * 1000;
    sayaclariGuncelle(t);
    await arkaKareyiAyarla(t);
  };

  // Sahneyi pencereye sığdır (önizleme). Render'da çağrılmaz: orada pencere zaten 1920x1080.
  function sigdir() {
    const k = Math.min(innerWidth / 1920, innerHeight / 1080);
    $("#sahne").style.transform = `scale(${k})`;
  }

  window.oynat = () => {
    sigdir();
    addEventListener("resize", sigdir);
    const bas = performance.now();
    const kare = (simdi) => {
      const t = ((simdi - bas) / 1000) % (SURE + 1);   // sonda 1 sn boşluk bırakıp başa dön
      window.seekTo(Math.min(t, SURE));
      requestAnimationFrame(kare);
    };
    requestAnimationFrame(kare);
  };

  window.seekTo(0);
  window.hazir = true;

  // Tarayıcıda doğrudan açıldıysa (render değilse) kendiliğinden oynat. Render Puppeteer
  // ile açar; Puppeteer'ın tarayıcısında navigator.webdriver true olur.
  if (!navigator.webdriver) {
    const dondur = new URLSearchParams(location.search).get("t");
    if (dondur != null) {
      sigdir();
      addEventListener("resize", sigdir);
      window.seekTo(Number(dondur));
    } else {
      window.oynat();
    }
  }
})();
