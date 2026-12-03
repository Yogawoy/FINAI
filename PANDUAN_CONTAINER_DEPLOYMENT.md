# 🚀 Panduan Deployment Container & Arsitektur Cloud FINAI
### Final Project Mata Kuliah Cloud Computing (Pertemuan 02)
**Program Studi Sistem Informasi — Fakultas Teknik — Universitas Trunojoyo Madura**
**Dosen Pengampu:** Firmansyah Adiputra

---

## 📌 Ringkasan Arsitektur yang Disediakan

Berdasarkan ketentuan **Slide 15, 18, dan 19** pada materi kuliah:
* **Front-End & Load Balancer:** Nginx Reverse Proxy (Port 80) yang mendistribusikan beban (*Round-Robin*) dan menginjeksi header bukti `X-Served-By`.
* **Back-End (Compute Layer):** Minimal **2 instance application server container** (`finai-backend-1` dan `finai-backend-2`) berbasis Next.js 16 Standalone.
* **Database (Storage Layer):** PostgreSQL 16 Alpine container dengan persistent storage volume, terisolasi di jaringan container/VM database terpisah.

```
                          ┌─────────────────────────┐
                          │   Pengguna / Browser    │
                          └────────────┬────────────┘
                                       │ HTTP / Port 80
                                       ▼
                     ┌───────────────────────────────────┐
                     │   Nginx Reverse Proxy / LB        │
                     │  (Round-Robin Load Balancer)      │
                     └─────────┬───────────────┬─────────┘
                               │               │
                 Upstream Req  │               │ Upstream Req
                     ┌─────────▼────────┐    ┌─▼────────────────┐
                     │ Application #1   │    │ Application #2   │
                     │ Container (3001) │    │ Container (3002) │
                     └─────────┬────────┘    └─────────┬────────┘
                               │                       │
                               └───────────┬───────────┘
                                           │ SQL Connection (Port 5432)
                                           ▼
                             ┌───────────────────────────┐
                             │ PostgreSQL 16 (Container) │
                             │ [VM Database Terpisah]    │
                             └───────────────────────────┘
```

---

## 🛠️ Berkas Konfigurasi yang Telah Dibuat (Tahap 1)

| Nama Berkas | Lokasi | Fungsi |
| :--- | :--- | :--- |
| `Dockerfile` | Root | Multi-stage build (Alpine Linux + Next.js Standalone + Prisma) ultra-ringan |
| `.dockerignore` | Root | Mencegah `node_modules`, `.git`, dan file evaluasi masuk ke build context |
| `nginx/nginx.conf` | `nginx/` | Konfigurasi upstream Round-Robin, websocket proxy, dan header bukti `X-Served-By` |
| `docker-compose.yml` | Root | Orkestrasi otomatis 1-mesin: DB + Auto Migration + 2 App Instance + Nginx LB |
| `docker-compose.db-vm.yml` | Root | Khusus dijalankan di VM Database jika memakai multi-VM terpisah |
| `docker-compose.backend-vm.yml` | Root | Khusus dijalankan di VM Application Server jika memakai multi-VM terpisah |
| `.env.docker.example` | Root | Template konfigurasi environment variables untuk container |

---

## 💻 1. Cara Menjalankan Secara Lokal (Uji Coba 1 Mesin)

Pastikan Docker & Docker Compose sudah terpasang dan aktif di komputer/laptop Anda:

### Langkah 1: Siapkan Environment Variable
Salin template `.env.docker.example` menjadi `.env`:
```bash
cp .env.docker.example .env
```
Isi nilai `GROQ_API_KEY` (dan `AUTH_SECRET`) pada file `.env`.

### Langkah 2: Bangun & Jalankan Seluruh Cluster Multi-Tier
Jalankan satu perintah berikut:
```bash
docker compose up -d --build
```
> **Apa yang terjadi secara otomatis?**
> 1. Container `finai-database` (PostgreSQL) akan aktif dan dicek kesehatannya (*healthcheck*).
> 2. Container `finai-db-migration` akan berjalan sekali untuk menjalankan `npx prisma db push` dan `npx prisma db seed` ke database.
> 3. Setelah migrasi sukses, 2 instance backend (`finai-backend-1` dan `finai-backend-2`) akan aktif.
> 4. Container `finai-load-balancer` (Nginx) akan aktif di port `80` dan mulai merutekan request.

---

## 🔍 2. Cara Verifikasi & Pengujian Bukti untuk Laporan (Slide 20)

### Uji 1: Cek Daftar Container yang Berjalan
Jalankan di terminal:
```bash
docker compose ps
```
**Ekspektasi Output:**
* `finai-database`: Status `Up (healthy)`
* `finai-backend-1`: Status `Up` (Port 3001 $\rightarrow$ 3000)
* `finai-backend-2`: Status `Up` (Port 3002 $\rightarrow$ 3000)
* `finai-load-balancer`: Status `Up` (Port 80 $\rightarrow$ 80)
*(👉 Ambil Screenshot untuk Laporan Bab Hasil Pengujian)*

---

### Uji 2: Pembuktian Load Balancing Round-Robin
Lakukan perintah `curl` sebanyak 2 kali berturut-turut untuk memeriksa header respons:

```bash
# Request Pertama
curl -I http://localhost

# Request Kedua
curl -I http://localhost
```

**Perhatikan header `X-Served-By`:**
* Pada request 1, akan muncul: `X-Served-By: 172.x.x.3:3000` (dilayani oleh `app-1`)
* Pada request 2, akan berganti: `X-Served-By: 172.x.x.4:3000` (dilayani oleh `app-2`)
*(👉 Ini adalah bukti konkret 100% otentik bahwa Nginx benar-benar membagi beban ke 2 backend instance).*

---

### Uji 3: Uji Ketahanan & Failover (High Availability)
Simulasikan jika salah satu instance backend mengalami crash/mati:

1. Matikan backend instance 1:
   ```bash
   docker stop finai-backend-1
   ```
2. Buka browser dan refresh `http://localhost`:
   Aplikasi **tetap berjalan normal tanpa error / zero downtime**, karena Nginx secara otomatis mengalihkan seluruh trafik ke `finai-backend-2`.
3. Hidupkan kembali instance 1:
   ```bash
   docker start finai-backend-1
   ```
   Trafik akan kembali terbagi secara otomatis.
*(👉 Uji coba ini sangat disukai dosen saat presentasi / live demo).*

---

## ☁️ 3. Panduan Deploy ke Multi-VM Cloud Terpisah (Slide 19)

Jika kelompok Anda menggunakan 2 atau 3 Virtual Machine terpisah (misal di AWS EC2, Google Cloud Compute Engine, DigitalOcean Droplet, atau Proxmox lab):

### Skenario A: 2 VM (VM 1: Backend + Nginx, VM 2: Database)
1. **Di VM 2 (Database):**
   * Upload repository / clone project.
   * Jalankan:
     ```bash
     docker compose -f docker-compose.db-vm.yml up -d
     ```
   * Catat IP Private dari VM 2 (misal: `10.0.1.50`).

2. **Di VM 1 (Application Server + Load Balancer):**
   * Buka terminal di VM 1, atur `DATABASE_URL` ke IP VM 2:
     ```bash
     export DATABASE_URL="postgresql://finai:finaisecretpassword@10.0.1.50:5432/finai?schema=public"
     ```
   * Jalankan migrasi database sekali:
     ```bash
     npx prisma db push && npx prisma db seed
     ```
   * Jalankan cluster backend & Nginx:
     ```bash
     docker compose -f docker-compose.backend-vm.yml up -d --build
     ```
   * Akses IP Publik VM 1 melalui browser di port 80!

---

## 📋 Checklist Tangkapan Layar (Screenshot) untuk Laporan Tugas Akhir

Saat menyusun laporan tertulis (Slide 20), siapkan screenshot berikut:
- [ ] Hasil perintah `docker compose ps` yang memperlihatkan minimal 4 container aktif.
- [ ] Hasil perintah `curl -I http://<IP-LB>` yang menampilkan header `X-Served-By` bergantian (Round-Robin).
- [ ] Log Nginx (`docker logs finai-load-balancer`) yang mencatat distribusi request ke IP upstream `app-1` dan `app-2`.
- [ ] Tampilan antarmuka web FINAI di browser yang diakses melalui Port 80 Load Balancer.
- [ ] Bukti Failover: Saat 1 container dimatikan (`docker stop`), web tetap bisa diakses tanpa error 502.
