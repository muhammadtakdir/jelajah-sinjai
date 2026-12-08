# Jelajah Sinjai - Web3 Tourism Platform

Jelajah Sinjai adalah aplikasi pariwisata modern berbasis Web3 untuk Kabupaten Sinjai. Menggabungkan kemudahan Web2 (Login Google) dengan transparansi blockchain Sui.

## 🚀 Fitur Utama

- **Peta Layar Penuh (Leaflet):** Eksplorasi interaktif dengan penanda (*marker*) kustom sesuai kategori.
- **Dynamic NFT Passport (Sui Dynamic Fields):** 
    - Setiap user mendapatkan NFT Paspor unik saat pertama kali login.
    - **Stempel Digital:** Setiap cekin di lokasi wisata akan menambahkan stempel ke dalam NFT tersebut secara on-chain.
    - **Evolusi Visual:** NFT berubah level dari **Bronze**, **Silver**, hingga **Gold** berdasarkan jumlah stempel yang dikumpulkan.
- **Gasless Experience:** Seluruh biaya transaksi blockchain (Mint NFT, Tambah Stempel, Kirim Aset) disponsori oleh Admin (Sponsor Wallet), sehingga user tidak butuh saldo SUI untuk membayar biaya gas.
- **Audit Trail (Admin History):** Setiap tindakan administratif (persetujuan lokasi, moderasi, hapus) dicatat lengkap dengan nama admin dan alamat wallet untuk transparansi antar tim admin.
- **Live User Tracking:** Lihat posisi GPS Anda secara real-time di peta (pulsing blue dot).
- **Integrasi Social Login via Web3Auth:** User login dengan Google (atau provider lain) dan secara otomatis mendapatkan wallet SUI yang terhubung.
- **Smart Cekin (Radius 20m):** Verifikasi kunjungan berbasis GPS dengan foto dan komentar.
- **Interaksi Sosial:**
    - Like & Diskusi (Komentar/Pertanyaan) di setiap lokasi.
    - Sistem Balasan Komentar (*Nested Replies*).
    - Like pada aktivitas cekin user lain.
- **Sistem Klaim Kepemilikan:** Pemilik usaha (kafe/hotel) dapat mengklaim lokasi mereka untuk verifikasi admin dan mengelola informasi secara mandiri.
- **Smart Add Location:** Fitur deteksi duplikasi nama tempat otomatis sebelum mengusulkan lokasi baru.
- **Leaderboard & Gamification:** Poin aktivitas dan Badge (Check-in Explorer, Location Explorer) untuk user teraktif.
- **Sistem Notifikasi:** Broadcast pengumuman dan event wisata langsung dari Admin ke semua user.
- **Aduan Masyarakat & Monitoring Publik:** Fitur pelaporan cepat keluhan warga (kategori *Layanan Publik*, *Sarana/Prasarana Umum*, *Kebersihan/Lingkungan*, dan *Kejadian*) beserta pemotretan langsung dari kamera maupun unggah galeri, deteksi lokasi otomatis dari metadata EXIF foto atau GPS kamera, tanggal aduan otomatis, kolom komentar publik, disposisi OPD penanggung jawab dinamis (pilih atau ketik baru untuk tersimpan permanen & dapat diedit admin), tracking detail **Sebelum vs Sesudah** (tanggapan resmi & foto bukti penanganan), serta dashboard **Monitoring & Rekap Publik** (grafik visual, tabel rekap per OPD/kategori, dan ekspor CSV).
- **Multi-Bahasa (ID/EN):** Dukungan penuh Bahasa Indonesia dan Inggris.

## 🛠️ Tech Stack

- **Frontend:** Next.js 16 (Webpack), React 19, Tailwind CSS 4.0, TanStack Query v5.
- **Web3:** `@web3auth/modal` v11 (`11.x`), `@mysten/sui` v2 (`SuiGrpcClient` via Sui gRPC, menggantikan public JSON-RPC yang sudah deprecated).
- **Explorer:** Suiscan (`suiscan.xyz`).
- **Smart Contracts:** Sui Move (Dynamic Fields & Events).
- **Backend:** Node.js (>= v22 / v24), Express 5, Prisma (PostgreSQL), `@mysten/sui` v2 (`SuiGrpcClient`).

## 📜 Smart Contracts (Sui Move)

Kontrak pintar berlokasi di folder `move/passport/`.

### Fitur Kontrak:
- **Paspor Dinamis:** Menggunakan `sui::dynamic_field` untuk menyimpan data stempel tanpa membatasi ukuran objek utama.
- **Threshold Evolusi:**
    - **Bronze:** 0-4 Stempel.
    - **Silver:** 5-14 Stempel (Visual Berubah).
    - **Gold:** 15+ Stempel (Visual Mewah).
- **Events:** Memancarkan `PassportMinted` dan `StampAdded` untuk tracking aktivitas on-chain.

**Package ID (Testnet):** `0x3732134993748c5f3d48edae049f45300444b51fab71a88bde0f82c9e3c45c6e`

## 📋 Konfigurasi Environment (.env.local)

```env
# Sui Network (Sui gRPC Endpoint)
NEXT_PUBLIC_SUI_NETWORK=testnet
NEXT_PUBLIC_SUI_TESTNET_URL=https://fullnode.testnet.sui.io:443
NEXT_PUBLIC_SUI_MAINNET_URL=https://fullnode.mainnet.sui.io:443

# API Backend
NEXT_PUBLIC_API_BASE_URL=https://db.sinjaikab.go.id/wisata/api

# Admin Config (Daftar email & wallet admin dipisahkan koma)
NEXT_PUBLIC_ADMIN_EMAILS=muhammadtakdir@example.com
NEXT_PUBLIC_ADMIN_ADDRESSES=0x...admin_wallet_address

# Google & Web3Auth (Sapphire Devnet)
NEXT_PUBLIC_GOOGLE_CLIENT_ID=your_google_id.apps.googleusercontent.com
NEXT_PUBLIC_WEB3AUTH_CLIENT_ID=your_web3auth_client_id
```

### Build & Instalasi Dependensi
- Proyek menggunakan [`.npmrc`](.npmrc) (`legacy-peer-deps=true`) agar instalasi `@web3auth/modal` v11 berjalan lancar di lingkungan lokal maupun Vercel.
- Script `npm run dev` dan `npm run build` menggunakan flag `--webpack` (Next.js 16 Webpack) beserta alias resolver di `next.config.ts`.

## 🛡️ Keamanan & Moderasi

1.  **Otorisasi Admin:** Endpoint sensitif (Delete, Approve, Hide) di backend dilindungi oleh *Whitelist Alamat SUI* dan Sub ID Google.
2.  **Audit Trail:** Setiap aksi admin dicatat di database aktivitas lengkap dengan Nama Admin dan Alamat Wallet untuk keperluan monitoring internal.
3.  **Filter Konten:** Filter otomatis terhadap kata kasar (*profanity*), iklan judi/spam, dan pesan berulang.
4.  **Moderasi Konten:** Admin dapat menyembunyikan komentar atau cekin yang melanggar etika langsung dari UI.
5.  **Verifikasi Lokasi:** Lokasi baru yang ditambahkan user tidak akan tampil di peta sebelum diverifikasi dan disetujui secara manual oleh admin.
6.  **Verifikasi Klaim:** Kepemilikan tempat harus melalui proses persetujuan manual oleh admin.
7.  **Perlindungan Data Pribadi (UU PDP):** Pelaporan aduan mendukung mode anonim (*privacy by default*), penyamaran nama tampilan publik, peniadaan eksposur `userId`/`suiAddress`/`googleSub` pada API aduan, redaksi otomatis NIK/nomor kontak/email, serta pembersihan metadata lokasi GPS/EXIF pada foto yang diunggah.

## 🔐 Status Web3 (Web3Auth v11 & Sui gRPC)

- **Social Login & Auth:** Menggunakan `@web3auth/modal` v11 (`WEB3AUTH_NETWORK.SAPPHIRE_DEVNET`) dengan custom Google Auth Connection ID `jelajahsinjai` (`modalConfig` pada `WALLET_CONNECTORS.AUTH`). Token sesi diambil melalui `getAuthTokenInfo()` untuk verifikasi JWKS di backend.
- **Wallet Generation:** Setelah login berhasil, provider aktif diakses lewat `connection.ethereumProvider` untuk mengekstrak `private_key` secara deterministik dan dikonversi menjadi `Ed25519Keypair` Sui (`@mysten/sui/keypairs/ed25519`) agar alamat wallet dan NFT Paspor pengguna tetap konsisten.
- **Sui gRPC Transport:** Seluruh pembacaan saldo (`getBalance`), daftar aset/NFT Paspor (`listBalances`, `listOwnedObjects`), serta eksekusi transaksi sponsor (`executeTransaction`, `signAndExecuteTransaction`, `listCoins`) di frontend dan backend berjalan menggunakan `SuiGrpcClient` (`@mysten/sui/grpc`).
- **Transaksi:** Pengguna menandatangani bytes transaksi yang telah disponsori oleh backend (`POST /api/sponsor`) menggunakan keypair masing-masing, tanpa memerlukan zk‑proof, ephemeral key, atau prover eksternal.

_(Catatan: repository awal menggunakan zkLogin, Web3Auth v9, dan JSON-RPC publik, tetapi sistem telah dimigrasikan ke Web3Auth v11 dan Sui gRPC seiring penghentian layanan JSON-RPC pada public fullnode Sui.)_

## 📂 Backend & Persyaratan Database (Prisma)

- Kode backend referensi berlokasi di `backend_fixes/index.js` (memerlukan Node.js >= v22/v24 dan `@mysten/sui@^2.4.0` untuk `SuiGrpcClient`).
- Gunakan file `backend_fixes/schema.prisma` sebagai acuan struktur tabel. Pastikan field `passportObjectId` pada model `User` tersedia untuk mencatat ID NFT Paspor user.

---
© 2026 Pemerintah Kabupaten Sinjai - Digitalisasi Wisata Sinjai.
Diberdayakan oleh Sui Network.
