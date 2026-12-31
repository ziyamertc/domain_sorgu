# Domain Sorgu

Türkçe alan adı (domain) sorgulama aracı. Bir alan adının kaç yıllık satın alındığını, ekstra satın alma yapmadan kaç gün kaldığını ve bitiş tarihini gösterir.

Hem tarayıcıda (web) hem de Windows'ta masaüstü uygulaması olarak çalışır. API anahtarı ya da üçüncü taraf veri servisi gerekmez. Veriler doğrudan RDAP ve WHOIS kayıtlarından okunur.

## Özellikler

- **Kayıt süresi ve kalan gün:** Alan adının satın alınan süresini, kalan gün sayısını ve bitiş tarihini gösterir.
- **Canlı sayaç:** Bitişe kalan süreyi saniye saniye günceller.
- **Son sorgular:** Yaptığın sorgular tarayıcıda saklanır, tek tıkla geri dönebilirsin.
- **Yenileme bildirimi:** Bir alan adının bitmesine 30 gün veya daha az kaldıysa bildirim gönderir. Bildirim aynı alan adı için günde bir kez çıkar.
- **Tema:** Açık ve koyu tema arasında geçiş yapabilirsin.
- **Kopyala ve PDF:** Sonucu panoya kopyalayabilir ya da PDF olarak kaydedebilirsin. Masaüstü uygulamasında PDF, kaydetme penceresiyle gerçek dosya olarak kaydedilir.
- **Karşılaştırma:** İki alan adını yan yana karşılaştırabilirsin.
- **Toplu sorgu:** Birden çok alan adını tek seferde sorgulayabilirsin.
- **Boşta alan adı kontrolü:** Alan adı boşsa, hangi uzantıların (örnek: `.com`, `.net`) boşta olduğunu kontrol edebilirsin.
- **Windows kurulum dosyası:** Kurulum, masaüstü ve başlat menüsü kısayolları oluşturur. Pencere, kısayol ve kurulum dosyası aynı simgeyi kullanır.

## Kurulum

### Hazır Windows kurulumu (kullanıcı için)

En kolay yol: [sürümler sayfasından](https://github.com/ziyamertc/domain_sorgu/releases/latest) `Domain.Sorgu.Setup.1.0.0.exe` dosyasını indir.

1. İndirilen dosyaya çift tıkla.
2. Kurulum penceresini takip et.
3. Masaüstünde oluşan **Domain Sorgu** kısayoluna çift tıkla.

Kurulumdan sonra ayrıca `node server.js` çalıştırman gerekmez. Uygulama kendi sunucusunu içinde başlatır.

Kurulum dosyasını kendin üretmek istersen `npm run dist` komutunu çalıştır. Dosya `dist-installer` klasörüne yazılır.

> Kurulum dosyası imzasızdır. Windows ilk açılışta uyarı gösterebilir. **Ek bilgi** ve **Yine de çalıştır** seçeneğine tıkla.

### Kaynaktan çalıştırma (geliştirici için)

Gerekenler: [Node.js](https://nodejs.org) 18 veya üzeri.

```bash
# Bağımlılıkları kur
npm install

# Web sürümünü başlat (http://localhost:3000)
npm start

# Masaüstü uygulamasını başlat
npm run app

# Windows kurulum dosyasını üret
npm run dist
```

Masaüstü uygulamasını kapatınca içindeki sunucu da kapanır. Web sürümünü ayrı kullanmak istersen `npm start` yeterlidir.

## Kullanım

1. Uygulamayı aç.
2. Kutuya alan adını yaz (örnek: `example.com`).
3. **Sorgula** düğmesine bas ya da Enter'a bas.
4. Sonuç kartında kayıt süresini, kalan günü ve bitiş tarihini görürsün.

Boşta olan bir alan adı sorgularsan uygulama bunu söyler ve boşta olan uzantıları listeler.

## Nasıl çalışır?

- `server.js` iki iş yapar: sayfayı sunar ve sorgu API'sini çalıştırır.
  - `GET /api/lookup?domain=...` alan adının kayıt bilgisini döndürür.
  - `GET /api/availability?domain=...` boşta olan uzantıları döndürür.
- Kayıt bilgisi önce RDAP ile denenir. RDAP yoksa WHOIS kullanılır. İkisi de yoksa sonuç "bilgi alınamadı" olarak döner.
- Kayıt süresi, kayıt tarihi ile bitiş tarihi arasındaki farktan hesaplanır.
- Sonuçlar tarayıcının `localStorage` alanında saklanır. Sunucuda veritabanı yoktur.

## Proje yapısı

```
domain_sorgu/
├── assets/               # Uygulama simgesi (png ve ico)
│   ├── icon.ico
│   └── icon.png
├── build/                # Kurulum dosyası simgeleri (electron-builder)
│   ├── icon.ico
│   ├── installerHeaderIcon.ico
│   ├── installerIcon.ico
│   └── uninstallerIcon.ico
├── electron/
│   ├── main.cjs          # Masaüstü uygulamasının ana süreci, sunucuyu başlatır
│   └── preload.cjs       # Bildirim ve PDF köprüsü
├── index.html            # Arayüz (HTML, CSS, JavaScript)
├── server.js             # Yerel sunucu, RDAP/WHOIS sorguları
├── package.json          # Betikler ve kurulum ayarları
└── README.md
```

`dist/`, `dist-installer/`, `node_modules/` ve `.freebuff/` klasörleri depoya yüklenmez.

## Teknolojiler

- **Arayüz:** HTML, CSS, JavaScript (ek kütüphane yok)
- **Sunucu:** Node.js (yerleşik modüller)
- **Masaüstü:** Electron ve electron-builder
- **Veri:** RDAP ve WHOIS

## Sınırlamalar

- Sonuç kalitesi kayıt şirketinin (registrar) RDAP/WHOIS verisine bağlıdır. Bazı uzantılar WHOIS bilgisi vermez ya da sorgu sınırı koyar.
- "Kalan gün", ekstra satın alma yapılmadığı varsayımıyla hesaplanır. Alan adı, kayıt süresi bitince yenilenmediyse silinir.
- Kurulum dosyası yalnızca Windows içindir. Web sürümü Node.js olan her yerde çalışır.
- Bu araç bilgi amaçlıdır. Resmi kayıt bilgisi için kayıt şirketine bak.

## Lisans

Bu proje kişisel kullanım için geliştirilmiştir.
