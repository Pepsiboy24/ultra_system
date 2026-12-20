/**
 * Landing Controller
 *
 * Relay marketing site, served as self-contained HTML from the Worker at
 * GET / (mounted at '/'), plus GET /privacy-policy linked from the footer.
 *
 * Rendered in-memory and sent with res.type('html').send(...) — the same
 * approach as invoiceController — so it works on Cloudflare Workers, where
 * express.static() cannot read files from disk.
 *
 * The signup form POSTs to /api/leads (leadController). No WhatsApp account
 * is connected here and no Embedded Signup is implemented — leads are for
 * manual follow-up only.
 */

const express = require('express');
const router = express.Router();

const LANDING_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Relay.ng — WhatsApp and Instagram ordering for restaurants</title>
<link rel="icon" type="image/png" href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAEaUlEQVR42u2aS28cRRSFz62q7p6XH0piEzvEIUiRI0QegiQEhJClwAr+AJA/wIoVf4AtG7ZsIlYgXopYIBYIpLBBKJFAIhA5BmIjZEeIJLYnnnE/6h4WM56MrbBKOepIXcua0XR9fe49997SyPy5GTzKy+ARXxVABVABVAAVQAVQAVQAD7Dcbv2wCEREBBAAAAHQ+3IDiIixJKGeec4ih8+p2v/MGNMcKTGACPPcd+6Is6becnsn3cRUtP9gNDnt9u03I+PFrZu3LrwHY0sJIMI8i6Zmxl59PZk5Eh18MpqYNq3RHd/qXP5+48ol0xyF+rIBGGZpPH1o7/m3h7dZ5BABAO/FRWOvvXn3x29FwPKFEGGtX1+lLwARkX4Su2jL7SxEmmfmoskDvr0mzoFhKILZqEBY5GKsWEsQImtff/L3O29ot9M/q6od21ObPcG0Cwn2XBNKAIjQF33PUQLQjfadzz5e/+YLiFA9qQBqs8dZFNKLq9IVMiqGwlucs6Ouc/lSz0R7m9HUDEQQLgt2sRJTFcZkK0ugwvQfZEbGxRiGy+KwAIO6uxVYxurddd3sDsuCcPETGmAQ2lvdgxhhnjHLtpoJoCgQ8P2HV0D+R5gtAu1ugBpQg7AA3HFukmKd2HvVxrdXqQTK6EKE7MgBgVKSmsTJQIj8n2WETIGgCtwngHxhx/ZIFIMUYwBki9fFOrKUNsrtISQi9D6amgFA9TBGOxvpn9ckTkAtGYD0PMcO/B4ArAVZO3qi18yB7P56JV/5S+IE5VRg2+kBba9JkrTOvjwY0Na++gjqpbx1YKi7BpDMnjj4/ufRgSfoC4nizs8/tL/70rTGwg6WbnfObwA0T73Ua0LF2M2FqyvvvgUx/WgrpQK8T4+gSipEVi9eyJYWTL0RMH13wUYHANSeY2p3Q4wF0Hr+FUlqWwN+KQHYy9T++Qmge+2nfHmpt1k/dtrtfYxFFraTC6oAMVSGCUDbq+nSAgAWhR3fVzt6kpshZ7Fdt1HmWfrHbwB6dxDNM3NhZ7HwSdwfuwZFyrp04ZcBWPPsOTs6Tl+UWYFtb9fU6umNeZDiIpDx44eTw7NMuzuEKlMObA8PSerFvzf92m0A9AXE1E++oFkqYsqqwA6AOPbrq9ny4mBSaJ6eExcxaCkIW8jM9npsmW1mN+YHbPWnT0VTM8xSlO9aRUCaKB4E0+CDvhEJoN40Wo3jz3GzK8aUMAfYn7x4TwJxUbp4va8GCaDxzItkyJHShQt+SlyjL6BKEiBUJY7z5UXdaEutAVXC14+dsa3RgGYarpXw6vZMiHUSxSZOxDrTHBEb9YxIrJUoFmvjQ0dqTz2r3U4oM3XB4idJ0qWF1YsfUgsQMCb9/aokNRbF7U8/SA7PwnuS0rtXNMFCSIL94UmE6aamw5dwkWm0AGjnLot8qMA1Ak6VLmQSJzVXbw5tKFQBmObocAtE9QFn4qATGXn/7FQfcgZ7GDPxQ1wVQAVQAVQAFUAFUAFUAA+w/gPjCODdlQ3buAAAAABJRU5ErkJggg==">
<meta name="theme-color" content="#D9431E">
<meta name="description" content="Relay takes your restaurant's orders on WhatsApp and Instagram, any hour, and sends a clean ticket to your kitchen. Flat monthly fee, no commission, first month free.">

<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Archivo:wght@500;600;700;800;900&family=IBM+Plex+Mono:wght@400;500;600&family=Inter:wght@400;500;600;700&display=swap" rel="stylesheet">
<style>
:root{
  --ink:#1F2C34;
  --ink-soft:#2C3D47;
  --paper:#FBF6EE;
  --paper-dim:#F3EADD;
  --signal:#D9431E;
  --signal-dim:#B73A18;
  --green:#B73A18;
  --green-soft:#FBE4DA;
  --amber:#F2A33A;
  --wa-green:#075E54;
  --wa-bubble:#DCF8C6;
  --gray:#667781;
  --gray-line: rgba(31,44,52,0.12);
  --paper-line: rgba(251,246,238,0.14);
  --display: 'Archivo', sans-serif;
  --body: 'Inter', sans-serif;
  --mono: 'IBM Plex Mono', monospace;
}

*{margin:0;padding:0;box-sizing:border-box;}
html{scroll-behavior:smooth;}
body{
  background:var(--paper);
  color:var(--ink);
  font-family:var(--body);
  -webkit-font-smoothing:antialiased;
  overflow-x:hidden;
}

@media (prefers-reduced-motion: reduce){
  *{animation-duration:0.01ms !important; animation-iteration-count:1 !important; transition-duration:0.01ms !important;}
}

a{color:inherit; text-decoration:none;}
button{font-family:inherit; cursor:pointer;}

:focus-visible{
  outline:3px solid var(--signal);
  outline-offset:3px;
}

.wrap{
  max-width:1180px;
  margin:0 auto;
  padding:0 32px;
}

/* ============ NAV ============ */
.nav{
  position:fixed;
  top:0; left:0; right:0;
  z-index:100;
  background:rgba(247,243,236,0.88);
  backdrop-filter:blur(10px);
  border-bottom:1px solid var(--gray-line);
}
.nav-inner{
  max-width:1180px;
  margin:0 auto;
  padding:18px 32px;
  display:flex;
  align-items:center;
  justify-content:space-between;
}
.logo{
  font-family:var(--display);
  font-weight:800;
  font-size:22px;
  letter-spacing:-0.02em;
  display:flex;
  align-items:center;
  gap:8px;
}
.logo-img{height:34px;width:auto;display:block;}
.logo-mark{
  width:10px;height:10px;
  background:var(--signal);
  border-radius:2px;
  display:inline-block;
  transform:rotate(45deg);
}
.nav-links{
  display:flex;
  gap:36px;
  font-size:15px;
  font-weight:500;
}
.nav-links a{opacity:0.75; transition:opacity 0.15s;}
.nav-links a:hover{opacity:1;}
.nav-cta{
  background:var(--ink);
  color:var(--paper);
  padding:10px 20px;
  border-radius:6px;
  font-weight:600;
  font-size:14px;
  border:none;
  transition:transform 0.15s ease, background 0.15s ease;
}
.nav-cta:hover{background:var(--signal); transform:translateY(-1px);}
.nav-mobile-toggle{display:none;}

@media (max-width:860px){
  .nav-links{display:none;}
  .nav-inner{padding:16px 20px;}
}

/* ============ HERO ============ */
.hero{
  padding:150px 0 90px;
  position:relative;
}
.hero-grid{
  display:grid;
  grid-template-columns:1.05fr 0.95fr;
  gap:56px;
  align-items:center;
}
.eyebrow{
  font-family:var(--mono);
  font-size:13px;
  letter-spacing:0.08em;
  text-transform:uppercase;
  color:var(--signal-dim);
  display:flex;
  align-items:center;
  gap:10px;
  margin-bottom:22px;
  font-weight:500;
}
.eyebrow::before{
  content:'';
  width:7px;height:7px;
  background:var(--green);
  border-radius:50%;
  animation:pulse 2s ease-in-out infinite;
}
@keyframes pulse{
  0%,100%{opacity:1; box-shadow:0 0 0 0 rgba(37,211,102,0.4);}
  50%{opacity:0.6; box-shadow:0 0 0 6px rgba(37,211,102,0);}
}
h1{
  font-family:var(--display);
  font-weight:800;
  font-size:clamp(38px, 5vw, 60px);
  line-height:1.02;
  letter-spacing:-0.025em;
  margin-bottom:24px;
}
h1 em{
  font-style:normal;
  color:var(--signal);
  position:relative;
}
.hero-sub{
  font-size:18px;
  line-height:1.6;
  color:var(--ink-soft);
  max-width:480px;
  margin-bottom:36px;
}
.hero-ctas{
  display:flex;
  gap:14px;
  align-items:center;
  margin-bottom:38px;
  flex-wrap:wrap;
}
.btn-primary{
  background:var(--signal);
  color:#FFFFFF;
  padding:16px 28px;
  border-radius:8px;
  font-weight:700;
  font-size:16px;
  border:none;
  display:inline-flex;
  align-items:center;
  gap:10px;
  transition:transform 0.15s ease, box-shadow 0.15s ease;
  box-shadow:0 4px 14px rgba(217,67,30,0.30);
}
.btn-primary:hover{background:var(--signal-dim); transform:translateY(-2px); box-shadow:0 8px 20px rgba(217,67,30,0.38);}
.btn-secondary{
  padding:16px 24px;
  font-weight:600;
  font-size:16px;
  color:var(--ink);
  border-bottom:2px solid var(--ink);
  transition:opacity 0.15s;
}
.btn-secondary:hover{opacity:0.65;}
.hero-proof{
  display:flex;
  gap:28px;
  font-size:14px;
  color:var(--gray);
  flex-wrap:wrap;
}
.hero-proof span{
  font-family:var(--mono);
  color:var(--ink);
  font-weight:600;
}

/* ============ PHONE MOCKUP ============ */
.phone-stage{
  display:flex;
  justify-content:center;
  position:relative;
}
.phone{
  width:320px;
  background:var(--ink);
  border-radius:36px;
  padding:12px;
  box-shadow:0 30px 60px -20px rgba(18,21,26,0.4), 0 0 0 1px rgba(18,21,26,0.05);
  position:relative;
}
.phone-screen{
  background:var(--paper-dim);
  border-radius:26px;
  overflow:hidden;
  height:560px;
  display:flex;
  flex-direction:column;
}
.phone-header{
  background:var(--wa-green);
  color:#fff;
  padding:16px 18px 14px;
  display:flex;
  align-items:center;
  gap:10px;
  font-size:14px;
  font-weight:600;
}
.phone-avatar{
  width:32px;height:32px;
  background:rgba(255,255,255,0.25);
  border-radius:50%;
  display:flex;
  align-items:center;
  justify-content:center;
  font-size:14px;
  font-weight:700;
}
.phone-header .status{
  font-size:11px;
  font-weight:400;
  opacity:0.85;
  display:block;
  margin-top:1px;
}
.phone-body{
  flex:1;
  padding:16px 12px;
  display:flex;
  flex-direction:column;
  gap:8px;
  overflow:hidden;
  background-image: radial-gradient(circle, rgba(139,131,120,0.08) 1px, transparent 1px);
  background-size:14px 14px;
}
.msg{
  max-width:78%;
  padding:9px 12px;
  border-radius:12px;
  font-size:13.5px;
  line-height:1.4;
  opacity:0;
  animation:msgIn 0.5s ease forwards;
}
.msg.in{
  background:#fff;
  align-self:flex-start;
  border-bottom-left-radius:3px;
}
.msg.out{
  background:var(--wa-bubble);
  align-self:flex-end;
  border-bottom-right-radius:3px;
  color:#1a3d2c;
}
.msg.out.bot{
  background:var(--ink);
  color:var(--paper);
}
.msg .time{
  display:block;
  font-size:9.5px;
  color:var(--gray);
  margin-top:3px;
  font-family:var(--mono);
}
.msg.out .time{text-align:right; color:rgba(26,61,44,0.5);}
.msg.out.bot .time{color:rgba(247,243,236,0.5);}

@keyframes msgIn{
  from{opacity:0; transform:translateY(8px);}
  to{opacity:1; transform:translateY(0);}
}

.msg1{animation-delay:0.3s;}
.msg2{animation-delay:1.1s;}
.msg3{animation-delay:1.9s;}
.msg4{animation-delay:2.7s;}
.msg5{animation-delay:3.5s;}

.receipt-chip{
  align-self:flex-end;
  background:var(--paper);
  border:1px dashed var(--gray);
  border-radius:8px;
  padding:10px 12px;
  font-family:var(--mono);
  font-size:11px;
  max-width:78%;
  opacity:0;
  animation:msgIn 0.5s ease forwards;
  animation-delay:4.3s;
  color:var(--ink-soft);
}
.receipt-chip .rline{display:flex; justify-content:space-between; margin-bottom:2px;}
.receipt-chip .rtotal{border-top:1px dashed var(--gray); margin-top:5px; padding-top:5px; font-weight:700;}

@media (max-width:960px){
  .hero-grid{grid-template-columns:1fr; text-align:left;}
  .phone-stage{margin-top:10px;}
  .hero{padding:120px 0 60px;}
}
@media (max-width:480px){
  .phone{width:100%; max-width:320px;}
}

/* ============ MARQUEE / TRUST ============ */
.trust-strip{
  border-top:1px solid var(--gray-line);
  border-bottom:1px solid var(--gray-line);
  padding:26px 0;
  overflow:hidden;
}
.trust-inner{
  display:flex;
  align-items:center;
  gap:14px;
  font-family:var(--mono);
  font-size:13px;
  color:var(--gray);
  text-transform:uppercase;
  letter-spacing:0.06em;
  justify-content:center;
  flex-wrap:wrap;
}
.trust-inner b{color:var(--ink); font-weight:600;}
.dot-sep{color:var(--gray-line); font-family:var(--body);}

/* ============ SECTION SHARED ============ */
section{padding:110px 0;}
.section-head{
  max-width:620px;
  margin-bottom:64px;
}
.tag{
  font-family:var(--mono);
  font-size:12.5px;
  text-transform:uppercase;
  letter-spacing:0.08em;
  color:var(--signal-dim);
  font-weight:600;
  margin-bottom:14px;
  display:block;
}
h2{
  font-family:var(--display);
  font-weight:800;
  font-size:clamp(28px, 3.6vw, 42px);
  letter-spacing:-0.02em;
  line-height:1.1;
  margin-bottom:16px;
}
.section-sub{
  font-size:17px;
  color:var(--gray);
  line-height:1.6;
}

/* ============ LEDGER (Before/After) ============ */
.ledger{
  background:var(--ink);
  color:var(--paper);
}
.ledger .tag{color:var(--amber);}
.ledger .section-sub{color:rgba(247,243,236,0.6);}
.ledger-table{
  border:1px solid var(--paper-line);
  border-radius:12px;
  overflow:hidden;
}
.ledger-row{
  display:grid;
  grid-template-columns:1fr 1fr;
}
.ledger-row + .ledger-row{border-top:1px solid var(--paper-line);}
.ledger-cell{
  padding:26px 30px;
  font-size:15.5px;
  line-height:1.55;
}
.ledger-cell:first-child{
  border-right:1px solid var(--paper-line);
  color:rgba(247,243,236,0.55);
}
.ledger-cell:last-child{
  color:var(--paper);
  font-weight:500;
  background:rgba(7,94,84,0.06);
}
.ledger-head-row{
  display:grid;
  grid-template-columns:1fr 1fr;
  border-bottom:1px solid var(--paper-line);
}
.ledger-head-cell{
  padding:16px 30px;
  font-family:var(--mono);
  font-size:12px;
  text-transform:uppercase;
  letter-spacing:0.08em;
}
.ledger-head-cell:first-child{
  border-right:1px solid var(--paper-line);
  color:rgba(247,243,236,0.4);
}
.ledger-head-cell:last-child{color:var(--amber);}
.strike{text-decoration:line-through; text-decoration-color:rgba(247,243,236,0.3); opacity:0.7;}
.check{color:var(--amber); margin-right:8px; font-weight:700;}

@media (max-width:720px){
  .ledger-row, .ledger-head-row{grid-template-columns:1fr;}
  .ledger-cell:first-child, .ledger-head-cell:first-child{border-right:none; border-bottom:1px solid var(--paper-line);}
}

/* ============ FEATURES (receipt line items) ============ */
.features-list{
  border-top:1px solid var(--gray-line);
}
.feature-row{
  display:grid;
  grid-template-columns:70px 1fr 1.3fr;
  gap:32px;
  padding:36px 0;
  border-bottom:1px solid var(--gray-line);
  align-items:start;
}
.feature-num{
  font-family:var(--mono);
  font-size:14px;
  color:var(--gray);
  padding-top:4px;
}
.feature-name{
  font-family:var(--display);
  font-weight:700;
  font-size:21px;
  letter-spacing:-0.01em;
}
.feature-desc{
  font-size:15.5px;
  color:var(--gray);
  line-height:1.65;
  max-width:480px;
}
@media (max-width:720px){
  .feature-row{grid-template-columns:40px 1fr; }
  .feature-desc{grid-column:2; }
}

/* ============ WHO IT'S FOR ============ */
.audience-grid{
  display:grid;
  grid-template-columns:repeat(4, 1fr);
  gap:1px;
  background:var(--gray-line);
  border:1px solid var(--gray-line);
  border-radius:14px;
  overflow:hidden;
}
.audience-card{
  background:var(--paper);
  padding:34px 26px;
  transition:background 0.2s;
}
.audience-card:hover{background:var(--paper-dim);}
.audience-emoji{
  margin-bottom:16px;
  display:block;
  color:var(--ink);
}
.audience-emoji svg{
  width:26px;
  height:26px;
  stroke-width:1.75;
}
.audience-title{
  font-family:var(--display);
  font-weight:700;
  font-size:17px;
  margin-bottom:8px;
}
.audience-desc{
  font-size:14px;
  color:var(--gray);
  line-height:1.5;
}
@media (max-width:860px){
  .audience-grid{grid-template-columns:1fr 1fr;}
}
@media (max-width:520px){
  .audience-grid{grid-template-columns:1fr;}
}

/* ============ PRICING (till receipt) ============ */
.pricing-wrap{
  display:flex;
  justify-content:center;
}
.pricing-grid{
  display:grid;
  grid-template-columns:repeat(3, 1fr);
  gap:22px;
  width:100%;
}
.price-card{
  background:#fff;
  border:1px solid var(--gray-line);
  border-radius:14px;
  padding:34px 28px;
  position:relative;
  display:flex;
  flex-direction:column;
}
.price-card.featured{
  background:var(--ink);
  color:var(--paper);
  border-color:var(--ink);
  transform:scale(1.03);
}
.price-card.featured .price-desc{color:rgba(247,243,236,0.55);}
.price-card.featured .price-tier-line{color:rgba(247,243,236,0.3);}
.featured-badge{
  position:absolute;
  top:-13px; left:28px;
  background:var(--signal);
  color:#fff;
  font-family:var(--mono);
  font-size:11px;
  text-transform:uppercase;
  letter-spacing:0.06em;
  padding:5px 12px;
  border-radius:20px;
  font-weight:600;
}
.price-tier{
  font-family:var(--display);
  font-weight:700;
  font-size:19px;
  margin-bottom:6px;
}
.price-desc{
  font-size:13.5px;
  color:var(--gray);
  margin-bottom:22px;
  min-height:36px;
}
.price-amount{
  font-family:var(--mono);
  font-size:38px;
  font-weight:600;
  margin-bottom:2px;
  letter-spacing:-0.01em;
}
.price-period{
  font-size:13px;
  color:var(--gray);
  margin-bottom:24px;
}
.price-card.featured .price-period{color:rgba(247,243,236,0.5);}
.price-tier-line{
  border-top:1px dashed var(--gray-line);
  margin:0 0 20px;
}
.price-features{
  list-style:none;
  display:flex;
  flex-direction:column;
  gap:11px;
  margin-bottom:28px;
  flex:1;
}
.price-features li{
  font-size:14px;
  display:flex;
  gap:9px;
  line-height:1.4;
}
.price-features li::before{
  content:'✓';
  color:var(--green);
  font-weight:700;
  flex-shrink:0;
}
.price-card.featured .price-features li::before{color:#FAFAF8;}
.price-btn{
  text-align:center;
  padding:13px;
  border-radius:8px;
  font-weight:600;
  font-size:14.5px;
  background:var(--paper-dim);
  color:var(--ink);
  transition:background 0.15s;
}
.price-btn:hover{background:var(--gray-line);}
.price-card.featured .price-btn{
  background:var(--signal);
  color:#fff;
}
.price-card.featured .price-btn:hover{background:var(--signal-dim);}

@media (max-width:860px){
  .pricing-grid{grid-template-columns:1fr; max-width:400px; margin:0 auto;}
  .price-card.featured{transform:none;}
}

/* ============ TESTIMONIAL ============ */
.testimonial-section{
  background:var(--green-soft);
}
.testimonial-wrap{
  max-width:760px;
  margin:0 auto;
  text-align:center;
}
.testimonial-quote{
  font-family:var(--display);
  font-weight:600;
  font-size:clamp(22px, 2.6vw, 30px);
  line-height:1.35;
  letter-spacing:-0.01em;
  color:var(--ink);
  margin-bottom:28px;
}
.testimonial-author{
  display:flex;
  align-items:center;
  justify-content:center;
  gap:12px;
  font-size:14.5px;
}
.testimonial-avatar{
  width:40px;height:40px;
  border-radius:50%;
  background:var(--green);
  color:#fff;
  display:flex;
  align-items:center;
  justify-content:center;
  font-weight:700;
  font-family:var(--display);
}
.testimonial-author-name{font-weight:700;}
.testimonial-author-role{color:var(--gray); font-size:13.5px;}

/* ============ FINAL CTA ============ */
.final-cta{
  background:var(--ink);
  color:var(--paper);
  text-align:center;
  position:relative;
  overflow:hidden;
}
.final-cta::before{
  content:'';
  position:absolute;
  top:-50%; left:50%;
  transform:translateX(-50%);
  width:800px; height:800px;
  background:radial-gradient(circle, rgba(37,211,102,0.15) 0%, transparent 65%);
  pointer-events:none;
}
.final-cta-inner{position:relative; z-index:1;}
.final-cta h2{color:var(--paper); margin-bottom:20px;}
.final-cta p{
  color:rgba(247,243,236,0.6);
  font-size:17px;
  max-width:480px;
  margin:0 auto 40px;
  line-height:1.6;
}
.final-cta .btn-primary{margin:0 auto;}

/* ============ FOOTER ============ */
footer{
  padding:50px 0;
  border-top:1px solid var(--gray-line);
}
.footer-inner{
  display:flex;
  justify-content:space-between;
  align-items:center;
  flex-wrap:wrap;
  gap:20px;
}
.footer-links{
  display:flex;
  gap:28px;
  font-size:14px;
  color:var(--gray);
}
.footer-links a:hover{color:var(--ink);}
.footer-copy{
  font-size:13px;
  color:var(--gray);
  font-family:var(--mono);
}

/* scroll reveal */
.reveal{
  opacity:0;
  transform:translateY(24px);
  transition:opacity 0.7s ease, transform 0.7s ease;
}
.reveal.is-visible{
  opacity:1;
  transform:translateY(0);
}
/* ============ HERO v2 (DoorDash-style stacked headline) ============ */
.hero-stack h1{
  font-size:clamp(40px, 6.2vw, 68px);
  line-height:0.98;
  margin-bottom:28px;
}
.hero-stack h1 span{display:block;}
.hero-form{
  display:flex;
  gap:10px;
  margin-bottom:14px;
  max-width:460px;
}
.hero-form input{
  flex:1;
  padding:16px 18px;
  border:1px solid var(--gray-line);
  border-radius:8px;
  font-family:inherit;
  font-size:15px;
  background:#fff;
}
.hero-form input:focus{outline:2px solid var(--signal); outline-offset:1px;}
.hero-fine{
  font-size:12.5px;
  color:var(--gray);
  line-height:1.5;
  max-width:440px;
}
.hero-fine a{text-decoration:underline;}

/* ============ WHAT-IS BAND ============ */
.whatis-band{
  background:var(--paper-dim);
  padding:80px 0;
}
.whatis-inner{
  max-width:760px;
  margin:0 auto;
  text-align:center;
}
.whatis-inner h2{margin-bottom:24px;}
.whatis-inner p{
  font-size:16.5px;
  line-height:1.75;
  color:var(--ink-soft);
  margin-bottom:18px;
}
.whatis-inner p:last-child{margin-bottom:0;}

/* ============ WHY LIST (icon-led, centered) ============ */
.why-list{
  max-width:560px;
  margin:0 auto;
  display:flex;
  flex-direction:column;
  gap:56px;
}
.why-item{text-align:center;}
.why-icon{
  width:52px; height:52px;
  margin:0 auto 18px;
  display:flex;
  align-items:center;
  justify-content:center;
  background:var(--green-soft);
  border-radius:14px;
  color:var(--green);
}
.why-icon svg{width:26px; height:26px;}
.why-item h3{
  font-family:var(--display);
  font-weight:700;
  font-size:19px;
  margin-bottom:8px;
}
.why-item p{
  font-size:15px;
  color:var(--gray);
  line-height:1.6;
  max-width:420px;
  margin:0 auto;
}

/* ============ SIGNUP DETAILS BAND (two-column) ============ */
.details-band{
  background:var(--green-soft);
  padding:80px 0;
}
.details-grid{
  display:grid;
  grid-template-columns:1fr 1fr;
  gap:48px;
  max-width:760px;
  margin:0 auto;
}
.details-col h3{
  font-family:var(--display);
  font-weight:700;
  font-size:16px;
  text-transform:uppercase;
  letter-spacing:0.04em;
  margin-bottom:18px;
}
.details-col ul{
  list-style:none;
  display:flex;
  flex-direction:column;
  gap:12px;
}
.details-col li{
  font-size:15px;
  line-height:1.5;
  padding-left:20px;
  position:relative;
}
.details-col li::before{
  content:'•';
  position:absolute;
  left:0;
  color:var(--green);
  font-weight:700;
}
@media (max-width:640px){
  .details-grid{grid-template-columns:1fr; gap:32px;}
}

/* ============ FAQ ACCORDION ============ */
.faq-list{
  max-width:720px;
  margin:0 auto;
  display:flex;
  flex-direction:column;
  gap:10px;
}
.faq-item{
  border:1px solid var(--gray-line);
  border-radius:10px;
  overflow:hidden;
  background:#fff;
}
.faq-question{
  width:100%;
  text-align:left;
  padding:20px 22px;
  display:flex;
  justify-content:space-between;
  align-items:center;
  font-family:var(--display);
  font-weight:600;
  font-size:15.5px;
  background:none;
  border:none;
  color:var(--ink);
}
.faq-chevron{
  flex-shrink:0;
  transition:transform 0.25s ease;
  color:var(--gray);
}
.faq-item.open .faq-chevron{transform:rotate(180deg); color:var(--green);}
.faq-answer{
  max-height:0;
  overflow:hidden;
  transition:max-height 0.3s ease;
}
.faq-answer-inner{
  padding:0 22px 20px;
  font-size:14.5px;
  color:var(--gray);
  line-height:1.6;
}
.price-grid{display:grid;grid-template-columns:repeat(3,1fr);gap:20px;max-width:980px;margin:0 auto;}
.price-card{background:#fff;border:1px solid var(--gray-line);border-radius:14px;padding:28px 24px;}
.price-card.rec{border:2px solid var(--ink);}
.price-name{font-family:var(--display);font-weight:800;font-size:20px;}
.price-amt{font-family:var(--display);font-weight:800;font-size:34px;margin:10px 0 4px;}
.price-amt small{font-size:14px;font-weight:500;color:var(--gray);}
.price-card p{font-size:14.5px;color:var(--gray);line-height:1.6;}
.price-note{max-width:760px;margin:28px auto 0;text-align:center;font-size:14.5px;color:var(--gray);line-height:1.7;}
.form-status{font-size:14.5px;min-height:20px;}
@media(max-width:800px){.price-grid{grid-template-columns:1fr;}}
</style>
</head>
<body>

<nav class="nav">
<div class="nav-inner">
<a href="/" class="logo" aria-label="Relay.ng home"><img class="logo-img" src="data:image/png;base64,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" alt="Relay.ng" width="110" height="53"></a>
<div class="nav-links">
<a href="#how">How it works</a>
<a href="#who">What you get</a>
<a href="#why">Why WhatsApp</a>
<a href="#pricing">Pricing</a>
</div>
<a href="#signup" class="nav-cta">Get my free month</a>
</div>
</nav>

<header class="hero">
<div class="wrap hero-grid">
<div class="hero-stack">
<div class="eyebrow">For restaurants · First month free</div>
<h1><span>Your orders.</span><span>Your WhatsApp.</span><span>Handled.</span></h1>
<p class="hero-sub">Relay takes your customers' orders on WhatsApp and Instagram, any hour of the day, and sends a clean ticket to your kitchen. Your number, your customers, no commission.</p>
<form class="hero-form" id="hero-form">
<input type="email" id="hero-email" placeholder="Email" required>
<button type="submit" class="btn-primary" style="padding:16px 28px;">Next</button>
</form>
<p class="hero-fine">First month free. No contract, no card needed. <a href="#how">See how it works</a></p>
</div>

<div class="phone-stage">
<div class="phone">
<div class="phone-screen">
<div class="phone-header">
<div class="phone-avatar">MT</div>
<div>
Mama Tee Kitchen
<span class="status">Relay is handling this chat</span>
</div>
</div>
<div class="phone-body">
<div class="msg in msg1">2 jolof rice and 1 chicken pls<span class="time">1:14 PM</span></div>
<div class="msg out bot msg2">Got it: 2x Jollof Rice, 1x Chicken. Total ₦6,500. Pickup or delivery?<span class="time">1:14 PM</span></div>
<div class="msg in msg3">Pickup<span class="time">1:15 PM</span></div>
<div class="msg out bot msg4">Order confirmed ✅ Your order number is 7C6DF6C8. Ready in about 20-25 min.<span class="time">1:15 PM</span></div>
<div class="receipt-chip">
<div class="rline"><span>2x Jollof Rice</span><span>₦5,000</span></div>
<div class="rline"><span>1x Chicken</span><span>₦1,500</span></div>
<div class="rline rtotal"><span>TOTAL</span><span>₦6,500</span></div>
</div>
</div>
</div>
</div>
</div>
</div>
</header>

<div class="trust-strip">
<div class="wrap trust-inner">
<span>Works on</span> <b>WhatsApp</b> <span class="dot-sep">·</span> <b>Instagram</b> <span class="dot-sep">·</span> <b>No commission</b>
</div>
</div>

<div class="whatis-band reveal">
<div class="wrap whatis-inner">
<h2>What is Relay</h2>
<p>Relay is an ordering assistant for restaurants that already sell over WhatsApp and Instagram. Customers write the way they normally do, like "2 jollof rice and 1 chicken". Relay checks it against your real menu and prices, asks for anything missing, confirms the order with an estimated time, and sends the ticket to your kitchen.</p>
<p>You keep your own WhatsApp number and your own customers, and you can still reply by hand whenever you want. Nobody on your team has to type an order.</p>
</div>
</div>

<section class="ledger" id="how">
<div class="wrap">
<div class="section-head reveal">
<span class="tag">How it works</span>
<h2>Everything happens inside the WhatsApp chat your customers already use.</h2>
</div>

<div class="features-list" style="border-top:1px solid var(--paper-line);">
<div class="feature-row reveal" style="border-bottom:1px solid var(--paper-line);">
<div class="feature-num" style="color:rgba(246,246,240,0.4);">01</div>
<div class="feature-name" style="color:var(--paper);">Customer messages your number</div>
<div class="feature-desc" style="color:rgba(246,246,240,0.55);">On WhatsApp or Instagram, in plain language, at any hour. No app to download.</div>
</div>
<div class="feature-row reveal" style="border-bottom:1px solid var(--paper-line);">
<div class="feature-num" style="color:rgba(246,246,240,0.4);">02</div>
<div class="feature-name" style="color:var(--paper);">Relay matches your menu</div>
<div class="feature-desc" style="color:rgba(246,246,240,0.55);">Items and prices come from your real menu. It forgives spelling mistakes and asks a quick question when something is unclear.</div>
</div>
<div class="feature-row reveal" style="border-bottom:1px solid var(--paper-line);">
<div class="feature-num" style="color:rgba(246,246,240,0.4);">03</div>
<div class="feature-name" style="color:var(--paper);">Customer confirms</div>
<div class="feature-desc" style="color:rgba(246,246,240,0.55);">They choose pickup or delivery and get an order number and an estimated time.</div>
</div>
<div class="feature-row reveal" style="border-bottom:1px solid var(--paper-line);">
<div class="feature-num" style="color:rgba(246,246,240,0.4);">04</div>
<div class="feature-name" style="color:var(--paper);">Your kitchen gets the ticket</div>
<div class="feature-desc" style="color:rgba(246,246,240,0.55);">A ticket arrives on WhatsApp with a Mark ready button. Tap it and the customer is told their order is ready.</div>
</div>
</div>
</div>
</section>



<section id="who" style="background:var(--paper-dim);">
<div class="wrap">
<div class="section-head reveal">
<span class="tag">What you get</span>
<h2>Built for restaurants that already sell on WhatsApp.</h2>
</div>
<div class="audience-grid reveal" style="grid-template-columns:repeat(3, 1fr);">
<div class="audience-card">
<span class="audience-emoji"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M11 21.73a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73Z"/><path d="M12 22V12"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="m7.5 4.27 9 5.15"/></svg></span>
<div class="audience-title">Your customers</div>
<div class="audience-desc">Order in everyday language, get an order number and a time estimate, and repeat their last order with one message.</div>
</div>
<div class="audience-card">
<span class="audience-emoji"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M3 2v7c0 1.1.9 2 2 2h4a2 2 0 0 0 2-2V2"/><path d="M7 2v20"/><path d="M21 15V2a5 5 0 0 0-5 5v6c0 1.1.9 2 2 2h3Zm0 0v7"/></svg></span>
<div class="audience-title">Your kitchen</div>
<div class="audience-desc">A ticket on WhatsApp for every confirmed order, with a Mark ready button. If a ticket cannot be delivered, our team is alerted and phones you.</div>
</div>
<div class="audience-card">
<span class="audience-emoji"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="m11 17 2 2a1 1 0 1 0 3-3"/><path d="m14 14 2.5 2.5a1 1 0 1 0 3-3l-3.88-3.88a3 3 0 0 0-4.24 0l-.88.88a1 1 0 1 1-3-3l2.81-2.81a5.79 5.79 0 0 1 7.06-.87l.47.28a2 2 0 0 0 1.42.25L21 4"/><path d="m21 3 1 11h-2"/><path d="M3 3 2 14l6.5 6.5a1 1 0 1 0 3-3"/><path d="M3 4h8"/></svg></span>
<div class="audience-title">You, the owner</div>
<div class="audience-desc">Mark items out of stock, change prices, update hours and open or close the restaurant with a text, or use the dashboard link we send you.</div>
</div>
</div>
</div>
</section>

<section id="why">
<div class="wrap">
<div class="section-head reveal" style="margin:0 auto 60px; text-align:center;">
<span class="tag" style="display:block; text-align:center;">Why WhatsApp</span>
<h2>Ordering tools fail when they ask customers to change their habits.</h2>
<p class="section-sub" style="margin:0 auto;">WhatsApp removes that friction.</p>
</div>
<div class="why-list reveal">
<div class="why-item">
<div class="why-icon"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2"/><path d="M12 18h.01"/></svg></div>
<h3>No downloads or logins</h3>
<p>Your customers already have WhatsApp and Instagram. They do not need another app or password.</p>
</div>
<div class="why-item">
<div class="why-icon"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg></div>
<h3>No forms</h3>
<p>Customers order in their own words instead of filling fields on a slow connection.</p>
</div>
<div class="why-item">
<div class="why-icon"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/></svg></div>
<h3>Where the conversation already is</h3>
<p>The order, the confirmation and the ready alert all stay in the same chat.</p>
</div>
<div class="why-item">
<div class="why-icon"><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="M6 8h.01M10 8h.01"/><path d="m14 15 2 2 4-4"/></svg></div>
<h3>Built for mobile data</h3>
<p>Lightweight text messages work reliably where web apps struggle.</p>
</div>
</div>
</div>
</section>

<div class="details-band reveal">
<div class="wrap">
<div class="section-head reveal" style="margin:0 auto 44px; text-align:center;">
<h2>Getting started</h2>
</div>
<div class="details-grid">
<div class="details-col">
<h3>What you need</h3>
<ul>
<li>A WhatsApp Business number (the WhatsApp Business app, not regular WhatsApp)</li>
<li>Your menu with prices</li>
<li>A different phone number for your kitchen to receive tickets</li>
</ul>
</div>
<div class="details-col">
<h3>How to sign up</h3>
<ul>
<li>Fill in the form below</li>
<li>We reach out on WhatsApp to set up a walkthrough</li>
<li>We connect your number and load your menu</li>
<li>You place a test order, then share your number with customers</li>
</ul>
</div>
</div>
</div>
</div>

<section id="pricing">
<div class="wrap">
<div class="section-head reveal" style="margin:0 auto 48px; text-align:center;">
<span class="tag" style="display:block; text-align:center;">Pricing</span>
<h2>One flat monthly fee. No commission.</h2>
<p class="section-sub" style="margin:0 auto;">Your first month is free. No contract. Meta's WhatsApp messaging costs are included.</p>
</div>
<div class="price-grid reveal">
<div class="price-card"><div class="price-name">Starter</div><div class="price-amt">₦8,000 <small>/ month</small></div><p>Up to 50 orders a month. Extra orders ₦150 each.</p></div>
<div class="price-card rec"><div class="price-name">Growth</div><div class="price-amt">₦40,000 <small>/ month</small></div><p>Up to 300 orders a month. Extra orders ₦150 each. Our recommended plan.</p></div>
<div class="price-card"><div class="price-name">Pro</div><div class="price-amt">₦120,000 <small>/ month</small></div><p>Up to 1,000 orders a month. Extra orders ₦150 each.</p></div>
</div>
<p class="price-note">An order counts when your customer confirms it. Chats that do not end in an order are not counted. Prices are in naira and exclude VAT, where it applies. Above 1,000 orders a month, or with several branches, we quote a custom plan.</p>
</div>
</section>

<section style="background:var(--paper-dim);">
<div class="wrap" style="max-width:720px;">
<div class="section-head reveal" style="margin-bottom:20px;">
<span class="tag">About Relay</span>
<h2>Built and operated by Moramjab Enterprises.</h2>
</div>
<p class="section-sub reveal" style="margin-bottom:16px;">Moramjab Enterprises is a business based in Nigeria. We build tools that help restaurants take and manage orders over WhatsApp and Instagram, without asking their customers to download a new app or learn a new habit.</p>
<p class="section-sub reveal">Questions about Relay? Message or call us on <a href="https://wa.me/2347026260030" style="text-decoration:underline;">07026260030</a>, or email <a href="mailto:amramgadzama7@yahoo.com" style="text-decoration:underline;">amramgadzama7@yahoo.com</a>.</p>
</div>
</section>

<section id="signup">
<div class="wrap" style="max-width:560px;">
<div class="section-head reveal" style="margin:0 auto 48px; text-align:center;">
<span class="tag" style="display:block; text-align:center;">Get started</span>
<h2>Tell us about your restaurant and we'll set you up for a walkthrough.</h2>
</div>

<form id="signup-form" class="reveal" style="display:flex; flex-direction:column; gap:16px;">
<div>
<label style="display:block; font-size:13.5px; font-weight:600; margin-bottom:6px;">Restaurant name</label>
<input type="text" name="business_name" required style="width:100%; padding:14px 16px; border:1px solid var(--gray-line); border-radius:8px; font-family:inherit; font-size:15px; background:#fff;">
</div>
<div>
<label style="display:block; font-size:13.5px; font-weight:600; margin-bottom:6px;">WhatsApp number</label>
<input type="tel" name="whatsapp_number" required style="width:100%; padding:14px 16px; border:1px solid var(--gray-line); border-radius:8px; font-family:inherit; font-size:15px; background:#fff;">
</div>
<div>
<label style="display:block; font-size:13.5px; font-weight:600; margin-bottom:6px;">Email</label>
<input type="email" id="signup-email" name="email" required style="width:100%; padding:14px 16px; border:1px solid var(--gray-line); border-radius:8px; font-family:inherit; font-size:15px; background:#fff;">
</div>
<button type="submit" class="btn-primary" style="justify-content:center; margin-top:8px;">Get my free month</button>
<div class="form-status" id="form-status" role="status"></div>
</form>
</div>
</section>

<section style="background:var(--paper-dim);">
<div class="wrap">
<div class="section-head reveal" style="margin:0 auto 44px; text-align:center;">
<h2>FAQ</h2>
</div>
<div class="faq-list reveal" id="faq-list">
<div class="faq-item">
<button class="faq-question">How does ordering with Relay work?<svg class="faq-chevron" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></button>
<div class="faq-answer"><div class="faq-answer-inner">Your customer messages your WhatsApp number or Instagram page as usual. Relay matches what they want to your menu, confirms the order and an estimated time, and sends the ticket to your kitchen on WhatsApp. When the kitchen taps Mark ready, the customer is told.</div></div>
</div>
<div class="faq-item">
<button class="faq-question">Do my customers need to download anything?<svg class="faq-chevron" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></button>
<div class="faq-answer"><div class="faq-answer-inner">No. Everything happens inside WhatsApp or Instagram, which your customers already use. There is no new app, login or form.</div></div>
</div>
<div class="faq-item">
<button class="faq-question">Do I keep my own WhatsApp number and customers?<svg class="faq-chevron" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></button>
<div class="faq-answer"><div class="faq-answer-inner">Yes. Relay connects to the WhatsApp Business number you already use, and you can still reply by hand. Relay takes no commission on your sales.</div></div>
</div>
<div class="faq-item">
<button class="faq-question">How much does Relay cost?<svg class="faq-chevron" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></button>
<div class="faq-answer"><div class="faq-answer-inner">Plans start at ₦8,000 a month for up to 50 orders, with ₦150 for each extra order. Your first month is free, there is no contract, and Meta's messaging costs are included. See the pricing section above.</div></div>
</div>
<div class="faq-item">
<button class="faq-question">Can customers pay in the chat?<svg class="faq-chevron" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></button>
<div class="faq-answer"><div class="faq-answer-inner">Not yet. For now customers pay when they collect or receive their order. Online payment is coming.</div></div>
</div>
<div class="faq-item">
<button class="faq-question">Does Relay bring me new customers?<svg class="faq-chevron" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></button>
<div class="faq-answer"><div class="faq-answer-inner">No. Relay handles the people who already message you, so you never miss an order or leave a chat waiting.</div></div>
</div>
</div>
</section>

<section class="final-cta">
<div class="wrap final-cta-inner reveal">
<h2>Ready to stop typing out every order by hand?</h2>
<p>Your first month is free. We'll reach out on WhatsApp to get you set up.</p>
<a href="#signup" class="btn-primary">Get my free month →</a>
</div>
</section>

<footer>
<div class="wrap footer-inner">
<a href="/" class="logo" aria-label="Relay.ng home"><img class="logo-img" src="data:image/png;base64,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" alt="Relay.ng" width="110" height="53"></a>
<div class="footer-links">
<span class="footer-copy">A product by Moramjab Enterprises</span>
<a href="/privacy-policy">Privacy Policy</a>
<a href="https://wa.me/2347026260030">WhatsApp 07026260030</a>
</div>
</div>
</footer>

<script>
const revealEls = document.querySelectorAll('.reveal');
const io = new IntersectionObserver((entries) => {
  entries.forEach(entry => {
    if(entry.isIntersecting){
      entry.target.classList.add('is-visible');
      io.unobserve(entry.target);
    }
  });
}, {threshold:0.15});
revealEls.forEach(el => io.observe(el));

// Loop the phone chat animation
function loopChat(){
  const msgs = document.querySelectorAll('.msg, .receipt-chip');
  msgs.forEach(m => {
    m.style.animation = 'none';
    void m.offsetWidth;
    m.style.animation = null;
  });
}
setInterval(loopChat, 7000);

// FAQ accordion
document.querySelectorAll('.faq-item').forEach(item => {
  const btn = item.querySelector('.faq-question');
  const answer = item.querySelector('.faq-answer');
  btn.addEventListener('click', () => {
    const isOpen = item.classList.contains('open');
    document.querySelectorAll('.faq-item.open').forEach(other => {
      if(other !== item){
        other.classList.remove('open');
        other.querySelector('.faq-answer').style.maxHeight = null;
      }
    });
    if(isOpen){
      item.classList.remove('open');
      answer.style.maxHeight = null;
    } else {
      item.classList.add('open');
      answer.style.maxHeight = answer.scrollHeight + 'px';
    }
  });
});
// Hero email -> jump to signup form with the email filled in
document.getElementById('hero-form').addEventListener('submit', function(e){
  e.preventDefault();
  document.getElementById('signup-email').value = document.getElementById('hero-email').value;
  document.getElementById('signup').scrollIntoView({behavior:'smooth'});
});

// Signup form -> POST /api/leads (restaurants only)
document.getElementById('signup-form').addEventListener('submit', async function(e){
  e.preventDefault();
  const form = e.target;
  const status = document.getElementById('form-status');
  const btn = form.querySelector('button[type=submit]');
  status.textContent = '';
  btn.disabled = true;
  try {
    const res = await fetch('/api/leads', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        business_name: form.business_name.value,
        whatsapp_number: form.whatsapp_number.value,
        business_category: 'restaurant',
        email: form.email.value
      })
    });
    const data = await res.json().catch(function(){ return {}; });
    if (res.ok && data.success) {
      form.reset();
      status.style.color = '#1DA851';
      status.textContent = 'Thanks! We will message you on WhatsApp shortly.';
    } else {
      status.style.color = '#B3261E';
      status.textContent = data.error || 'Something went wrong. Please try again.';
    }
  } catch (err) {
    status.style.color = '#B3261E';
    status.textContent = 'Could not reach the server. Please check your connection and try again.';
  }
  btn.disabled = false;
});
</script>

</body>
</html>`;

const PRIVACY_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Relay.ng — Privacy Policy</title>
<link rel="icon" type="image/png" href="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAEaUlEQVR42u2aS28cRRSFz62q7p6XH0piEzvEIUiRI0QegiQEhJClwAr+AJA/wIoVf4AtG7ZsIlYgXopYIBYIpLBBKJFAIhA5BmIjZEeIJLYnnnE/6h4WM56MrbBKOepIXcua0XR9fe49997SyPy5GTzKy+ARXxVABVABVAAVQAVQAVQAD7Dcbv2wCEREBBAAAAHQ+3IDiIixJKGeec4ih8+p2v/MGNMcKTGACPPcd+6Is6becnsn3cRUtP9gNDnt9u03I+PFrZu3LrwHY0sJIMI8i6Zmxl59PZk5Eh18MpqYNq3RHd/qXP5+48ol0xyF+rIBGGZpPH1o7/m3h7dZ5BABAO/FRWOvvXn3x29FwPKFEGGtX1+lLwARkX4Su2jL7SxEmmfmoskDvr0mzoFhKILZqEBY5GKsWEsQImtff/L3O29ot9M/q6od21ObPcG0Cwn2XBNKAIjQF33PUQLQjfadzz5e/+YLiFA9qQBqs8dZFNKLq9IVMiqGwlucs6Ouc/lSz0R7m9HUDEQQLgt2sRJTFcZkK0ugwvQfZEbGxRiGy+KwAIO6uxVYxurddd3sDsuCcPETGmAQ2lvdgxhhnjHLtpoJoCgQ8P2HV0D+R5gtAu1ugBpQg7AA3HFukmKd2HvVxrdXqQTK6EKE7MgBgVKSmsTJQIj8n2WETIGgCtwngHxhx/ZIFIMUYwBki9fFOrKUNsrtISQi9D6amgFA9TBGOxvpn9ckTkAtGYD0PMcO/B4ArAVZO3qi18yB7P56JV/5S+IE5VRg2+kBba9JkrTOvjwY0Na++gjqpbx1YKi7BpDMnjj4/ufRgSfoC4nizs8/tL/70rTGwg6WbnfObwA0T73Ua0LF2M2FqyvvvgUx/WgrpQK8T4+gSipEVi9eyJYWTL0RMH13wUYHANSeY2p3Q4wF0Hr+FUlqWwN+KQHYy9T++Qmge+2nfHmpt1k/dtrtfYxFFraTC6oAMVSGCUDbq+nSAgAWhR3fVzt6kpshZ7Fdt1HmWfrHbwB6dxDNM3NhZ7HwSdwfuwZFyrp04ZcBWPPsOTs6Tl+UWYFtb9fU6umNeZDiIpDx44eTw7NMuzuEKlMObA8PSerFvzf92m0A9AXE1E++oFkqYsqqwA6AOPbrq9ny4mBSaJ6eExcxaCkIW8jM9npsmW1mN+YHbPWnT0VTM8xSlO9aRUCaKB4E0+CDvhEJoN40Wo3jz3GzK8aUMAfYn7x4TwJxUbp4va8GCaDxzItkyJHShQt+SlyjL6BKEiBUJY7z5UXdaEutAVXC14+dsa3RgGYarpXw6vZMiHUSxSZOxDrTHBEb9YxIrJUoFmvjQ0dqTz2r3U4oM3XB4idJ0qWF1YsfUgsQMCb9/aokNRbF7U8/SA7PwnuS0rtXNMFCSIL94UmE6aamw5dwkWm0AGjnLot8qMA1Ak6VLmQSJzVXbw5tKFQBmObocAtE9QFn4qATGXn/7FQfcgZ7GDPxQ1wVQAVQAVQAFUAFUAFUAA+w/gPjCODdlQ3buAAAAABJRU5ErkJggg==">
<meta name="theme-color" content="#D9431E">
<style>
  body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
    background: #FBF6EE; color: #1F2C34; line-height: 1.7; }
  .wrap { max-width: 760px; margin: 0 auto; padding: 40px 20px 72px; }
  h1 { color: #1F2C34; font-size: 32px; margin: 0 0 8px; }
  h2 { color: #1F2C34; font-size: 19px; margin: 32px 0 6px; }
  a { color: #B73A18; }
  .brand { display: inline-block; margin-bottom: 28px; }
  .brand img { height: 34px; width: auto; display: block; }
  .updated { color: #667781; font-size: 13px; margin-bottom: 28px; }
  table { width: 100%; border-collapse: collapse; margin: 14px 0; font-size: 14px; }
  th, td { text-align: left; padding: 9px 11px; border: 1px solid #E3D9CB; vertical-align: top; }
  th { background: #F3EADD; }
  ul { padding-left: 20px; }
  li { margin-bottom: 6px; }
  .contact-box { margin-top: 10px; padding: 14px 16px; border: 1px solid #E3D9CB; border-radius: 8px; background: #F3EADD; }
</style>
</head>
<body>
<div class="wrap">
  <a class="brand" href="/" aria-label="Relay.ng home"><img src="data:image/png;base64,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" alt="Relay.ng"></a>
  <h1>Privacy Policy</h1>
  <div class="updated">Last updated: December 17, 2026</div>

  <p>Relay.ng (&ldquo;Relay&rdquo;, &ldquo;we&rdquo;, &ldquo;us&rdquo; or &ldquo;our&rdquo;) is an ordering assistant for restaurants, built and operated by Moramjab Enterprises, a business based in Nigeria. Relay takes orders for a restaurant over WhatsApp and Instagram, and sends each order to the restaurant&rsquo;s kitchen.</p>

  <h2>1. Who this policy covers</h2>
  <ul>
    <li><strong>Restaurant clients:</strong> restaurants and food businesses that use Relay to take orders.</li>
    <li><strong>Customers:</strong> people who message a Relay-powered WhatsApp number or Instagram account to place an order with one of our restaurant clients.</li>
    <li><strong>Prospective clients:</strong> people who submit the sign-up form on this site or contact us.</li>
  </ul>

  <h2>2. Information we collect</h2>
  <table>
    <tr><th>Category</th><th>Examples</th></tr>
    <tr><td>Sign-up details</td><td>Restaurant name, WhatsApp number, and email address submitted through our website form.</td></tr>
    <tr><td>Messaging data</td><td>Phone number or Instagram account, message content, message times, and delivery and read status, received through the WhatsApp Business Platform and Instagram messaging, both operated by Meta.</td></tr>
    <tr><td>Order information</td><td>Items ordered, quantities, prices, pickup or delivery choice, delivery address, location pin and landmark, the customer&rsquo;s name, and order history.</td></tr>
    <tr><td>Restaurant account information</td><td>Restaurant name, address, opening hours, delivery areas and fees, menu and prices, and the kitchen and owner phone numbers provided to us.</td></tr>
    <tr><td>Conversation state</td><td>The current stage of an in-progress order (for example, waiting for the customer to confirm), stored so that multi-step conversations work.</td></tr>
  </table>
  <p>Online payment is not yet part of Relay. Customers currently pay the restaurant directly when they collect or receive their order. If we add online payment, we will update this policy before it goes live.</p>

  <h2>3. How we use this information</h2>
  <ul>
    <li>To respond to sign-up requests and set up your restaurant.</li>
    <li>To receive, understand and process orders sent through WhatsApp and Instagram, including using automated language processing to read order messages.</li>
    <li>To match each order to the right restaurant and menu item.</li>
    <li>To send order confirmations, time estimates and &ldquo;order ready&rdquo; messages to customers.</li>
    <li>To send tickets to the restaurant&rsquo;s kitchen and notify the restaurant about new, changed or cancelled orders.</li>
    <li>To remember a returning customer&rsquo;s name and last order so they can repeat it.</li>
    <li>To keep order history and basic reporting for our restaurant clients.</li>
    <li>To troubleshoot, secure and improve the reliability of the service.</li>
  </ul>
  <p>We do not sell personal information, and we do not use customer messaging data for advertising.</p>

  <h2>4. How information is processed and stored</h2>
  <ul>
    <li>Messages are sent and received through the WhatsApp Business Platform and Instagram messaging, both operated by Meta and subject to Meta&rsquo;s own terms and policies.</li>
    <li>Order messages are read by an AI language model that extracts details such as the item and quantity from natural language.</li>
    <li>Order, restaurant and menu data is stored in a hosted database, with access restricted to Relay&rsquo;s operating systems and team.</li>
  </ul>

  <h2>5. Data sharing</h2>
  <ul>
    <li>With the restaurant an order belongs to. A restaurant only sees its own orders and customers, never another restaurant&rsquo;s data.</li>
    <li>With Meta, as the operator of the WhatsApp Business Platform and Instagram messaging used to send and receive messages.</li>
    <li>With the service providers that host our systems and run the language processing, only as needed to run Relay.</li>
    <li>Where required by law, or to protect the rights, safety or property of Relay, our clients or the public.</li>
  </ul>

  <h2>6. Data retention</h2>
  <p>We keep order and messaging data for as long as reasonably necessary to provide the service, keep accurate business records and meet legal or accounting obligations. Restaurant clients may ask us to delete their account data, subject to any records we must keep.</p>

  <h2>7. Your choices</h2>
  <ul>
    <li>Customers can stop messaging a Relay-powered WhatsApp number or Instagram account at any time to end an interaction.</li>
    <li>You may ask to see, correct or delete your personal information by contacting us using the details below.</li>
    <li>Restaurant clients can ask for an export or deletion of their restaurant&rsquo;s stored data.</li>
  </ul>

  <h2>8. Children&rsquo;s privacy</h2>
  <p>Relay is intended for business use and is not directed at children. We do not knowingly collect personal information from children.</p>

  <h2>9. Changes to this policy</h2>
  <p>We may update this policy from time to time. Material changes will be reflected by updating the &ldquo;Last updated&rdquo; date above.</p>

  <h2>10. Contact</h2>
  <div class="contact-box">
    Questions or data requests? Message or call us on <a href="https://wa.me/2347026260030">07026260030</a>, or email <a href="mailto:amramgadzama7@yahoo.com">amramgadzama7@yahoo.com</a>.
  </div>

  <p style="margin-top:32px;"><a href="/">&larr; Back to Relay.ng</a></p>
</div>
</body>
</html>
`;
  router.get('/', (req, res) => {
    res.status(200).type('html').send(LANDING_HTML);
  });

  router.get('/privacy-policy', (req, res) => {
    res.status(200).type('html').send(PRIVACY_HTML);
  });

  module.exports = router;
  module.exports.LANDING_HTML = LANDING_HTML;
