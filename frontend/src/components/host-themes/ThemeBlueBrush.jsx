import React from 'react';
import FitText from './FitText';

const FMT = (n) => Number(n || 0).toLocaleString('en-IN');

export default function ThemeBlueBrush({
  currentPlayer, currentBid, highestBid, bidFlash,
  teams, sponsorLabel = 'SPONSOR', sponsorName, sponsorLogo, getImageUrl, setPreviewImage,
  showAge = true, showCategory = true, showSerialNo = true,
}) {
  const winningTeam = highestBid
    ? teams.find(t => t.name === highestBid.team_name || t.id === highestBid.team_id)
    : null;

  const nameParts = (currentPlayer?.name || '').trim().split(/\s+/);
  const firstName = nameParts[0] || '';
  const lastName = nameParts.slice(1).join(' ') || '';

  return (
    <div className="relative w-full h-full flex flex-col justify-between overflow-hidden select-none" style={{ background: '#EFF3FB', fontFamily: "'Inter', sans-serif" }}>

      {/* ── BG ── */}
      <div className="absolute inset-0 pointer-events-none">
        <div className="absolute inset-0" style={{ background: 'linear-gradient(145deg, #F8FAFD 0%, #EEF3FA 50%, #E3ECF8 100%)' }} />
        <img src="/stadium_img.webp" alt="" aria-hidden className="absolute inset-0 w-full h-full object-cover opacity-[0.06]" />

        {/* Blue paint splash SVG */}
        <svg className="absolute inset-0 w-full h-full" viewBox="0 0 1200 700" preserveAspectRatio="xMidYMid slice" xmlns="http://www.w3.org/2000/svg">
          <path d="M310 700 Q370 420 420 220 Q440 90 530 -20 L660 -20 Q600 90 570 240 Q530 450 490 700 Z" fill="#0047CC" opacity="0.88" />
          <path d="M270 700 Q330 390 380 160 Q400 40 480 -20 L540 -20 Q460 60 440 200 Q400 420 350 700 Z" fill="#1E6BFF" opacity="0.6" />
          <path d="M440 700 Q470 510 480 360 Q488 230 520 80 L550 20 L565 20 Q530 90 520 240 Q505 390 475 700 Z" fill="#002D8A" opacity="0.7" />
          <path d="M360 700 Q380 490 395 340 Q406 210 430 70 L450 -10 L460 -10 Q435 80 425 220 Q412 370 390 700 Z" fill="#FFFFFF" opacity="0.15" />
          <ellipse cx="240" cy="640" rx="32" ry="12" fill="#0047CC" opacity="0.6" transform="rotate(-30 240 640)" />
          <circle cx="210" cy="620" r="10" fill="#0047CC" opacity="0.55" />
          <circle cx="530" cy="665" r="7" fill="#002D8A" opacity="0.5" />
          <circle cx="500" cy="30" r="14" fill="#0047CC" opacity="0.6" />
          <circle cx="525" cy="15" r="8" fill="#1E6BFF" opacity="0.5" />
        </svg>
      </div>

      {/* ── MAIN CONTENT ── */}
      <div className="relative z-10 flex-1 flex flex-col lg:flex-row items-center lg:items-stretch min-h-0 w-full max-w-7xl lg:max-w-none mx-auto p-4 sm:p-6 lg:p-0 gap-6 lg:gap-0">

        {/* LEFT: Logo + Player Info (centered within left column) */}
        <div className="w-full lg:w-[33%] min-w-0 flex flex-col justify-between items-center text-center py-2 lg:py-4 xl:py-6 px-4 lg:px-8 shrink-0">
          <img src="/ezauction.png" alt="ezAuction" className="h-12 sm:h-14 md:h-16 lg:h-20 xl:h-24 object-contain self-center mb-2 lg:mb-3 drop-shadow-md" />

          <div className="flex-1 flex flex-col justify-center items-center gap-2 w-full">
            <h1 className="w-full m-0">
              <FitText text={currentPlayer?.name || ''} maxPx={108} vw={window.innerWidth < 1024 ? 9 : 5.6} maxVh={32} className="font-black uppercase leading-[1.0] drop-shadow-sm text-center" style={{ letterSpacing: '-0.02em', color: '#061E4E' }}>
              <span className="block">{firstName}</span>
              {lastName && <span className="block" style={{ color: '#0047CC' }}>{lastName}</span>}
              </FitText>
            </h1>

            {/* Role & Category (side by side on same level) */}
            <div className="mt-1 flex items-center justify-center gap-2 flex-wrap">
              <span className="inline-block bg-[#0047CC] text-white text-xs md:text-sm font-black uppercase tracking-[0.15em] px-3.5 py-1 md:px-4 md:py-1.5 rounded-lg shadow-[0_4px_16px_rgba(0,71,204,0.3)]">
                {currentPlayer?.role || 'PLAYER'}
              </span>
              {showCategory && currentPlayer?.category && (
                <span className="inline-flex items-center bg-[#0047CC]/10 text-[#0047CC] border border-[#0047CC]/30 text-xs md:text-sm font-black uppercase tracking-[0.2em] px-3.5 py-1 md:px-4 md:py-1.5 rounded-full shadow-[0_2px_12px_rgba(0,71,204,0.15)]">
                  <span>{currentPlayer.category}</span>
                </span>
              )}
            </div>

            {/* Elegant divider */}
            <div className="w-28 sm:w-32 h-[1px] my-1 opacity-25" style={{ background: 'linear-gradient(90deg, transparent, #0047CC, transparent)' }} />

            <div className="flex flex-col items-center gap-2 sm:gap-3 mt-1 sm:mt-2 w-full">
              {(showAge || (showSerialNo && currentPlayer?.serial_number != null)) && (
                <div className="flex items-center justify-center gap-4">
                  {showSerialNo && currentPlayer?.serial_number != null && (
                    <div className="text-[#061E4E] font-black text-xl sm:text-2xl md:text-3xl leading-none">
                      <span className="text-[#0047CC]">#</span>{currentPlayer.serial_number}
                    </div>
                  )}
                  {showSerialNo && currentPlayer?.serial_number != null && showAge && (
                    <div className="w-[1px] h-6 sm:h-7 bg-[#0047CC]/25" />
                  )}
                  {showAge && (
                    <div className="flex flex-col items-center">
                      <span className="text-slate-600 text-[10px] sm:text-xs font-black uppercase tracking-[0.25em]">AGE</span>
                      <div className="text-[#061E4E] font-black text-xl sm:text-2xl md:text-3xl leading-none mt-0.5">
                        {currentPlayer?.age || '—'} <span className="text-slate-500 text-xs sm:text-sm font-bold">YRS</span>
                      </div>
                    </div>
                  )}
                </div>
              )}
              <div className="flex flex-col items-center mt-1">
                <span className="text-[#0047CC] text-[10px] sm:text-xs font-black uppercase tracking-[0.25em]">BASE PRICE</span>
                <div className="text-[#0047CC] font-black font-mono text-2xl sm:text-3xl md:text-4xl lg:text-5xl leading-none mt-0.5">
                  ₹{FMT(currentPlayer?.base_price)}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* CENTER: Player Image with Stage-Lit Radial Spotlight */}
        <div className="w-full lg:flex-1 min-w-0 relative flex items-center justify-center p-2 sm:p-4 lg:p-5 overflow-visible lg:overflow-hidden shrink-0">
          {/* Ambient subtle royal blue stage aura behind player */}
          <div className="absolute w-[280px] h-[280px] sm:w-[380px] sm:h-[380px] lg:w-[500px] lg:h-[500px] rounded-full blur-[70px] sm:blur-[90px] lg:blur-[100px] pointer-events-none opacity-20"
            style={{ background: 'radial-gradient(circle, #0047CC 0%, #60A5FA 50%, transparent 70%)' }}
          />
          {currentPlayer?.image ? (
            <img
              src={getImageUrl(currentPlayer.image)}
              alt={currentPlayer.name}
              onClick={() => setPreviewImage?.(getImageUrl(currentPlayer.image))}
              className={`relative z-10 cursor-pointer max-h-[36vh] sm:max-h-[44vh] ${(sponsorName || sponsorLogo) ? 'lg:max-h-[78vh]' : 'lg:max-h-[88vh]'} w-auto max-w-full object-contain rounded-2xl md:rounded-3xl shadow-[0_12px_36px_rgba(0,0,0,0.22)] lg:shadow-[0_20px_50px_rgba(0,0,0,0.28)] border border-[#0047CC]/30 transition-transform duration-200 hover:scale-[1.01]`}
              onError={e => { e.target.onerror = null; e.target.style.display = 'none'; }}
            />
          ) : (
            <div className="relative z-10 text-7xl sm:text-8xl lg:text-9xl opacity-20">🏏</div>
          )}
        </div>

        {/* RIGHT: High-Contrast Bid Section in Crisp Card */}
        <div className="w-full lg:w-[34%] min-w-0 max-w-md lg:max-w-none flex flex-col justify-center items-center px-4 sm:px-6 lg:px-8 py-3 lg:py-8 relative z-20 shrink-0">
          <div className="w-full bg-white/95 border-2 border-[#0047CC]/30 rounded-2xl sm:rounded-3xl p-4 sm:p-6 lg:p-8 backdrop-blur-xl shadow-[0_10px_35px_rgba(0,71,204,0.14)] lg:shadow-[0_16px_50px_rgba(0,71,204,0.18)] flex flex-col items-center gap-2 text-center">
            <span className="text-[#0047CC] text-xs md:text-sm font-black uppercase tracking-[0.25em] sm:tracking-[0.3em]">
              CURRENT BID
            </span>

            <FitText
              text={`₹${FMT(currentBid)}`}
              maxPx={124}
              vw={window.innerWidth < 1024 ? 13 : 6.4}
              className={`font-black font-mono text-[#003B9E] leading-none transition-transform duration-200 ${bidFlash ? 'scale-110' : ''}`}
            />

            <div className="mt-2 sm:mt-3 min-h-[60px] sm:min-h-[70px] flex flex-col items-center justify-center w-full">
              {highestBid ? (
                <div className="animate-team-bounce flex flex-col items-center gap-2 lg:gap-3 bg-gradient-to-r from-blue-500/15 via-blue-500/10 to-blue-500/5 border-2 border-[#0047CC] px-4 py-4 lg:px-5 lg:py-5 rounded-xl lg:rounded-2xl w-full shadow-[0_4px_25px_rgba(0,71,204,0.18)]">
                  {winningTeam?.logo ? (
                    <img src={getImageUrl(winningTeam.logo)} alt={highestBid.team_name}
                      className="w-24 h-24 sm:w-28 sm:h-28 lg:w-[clamp(110px,22vh,250px)] lg:h-[clamp(110px,22vh,250px)] rounded-xl object-contain p-0.5 border-2 border-[#0047CC] shadow-md shrink-0 bg-white"
                      onError={e => { e.target.style.display = 'none'; }} />
                  ) : (
                    <div className="w-24 h-24 sm:w-28 sm:h-28 lg:w-[clamp(110px,22vh,250px)] lg:h-[clamp(110px,22vh,250px)] rounded-xl flex items-center justify-center font-black text-5xl lg:text-7xl text-white bg-[#0047CC] shrink-0 shadow-md">
                      {(highestBid.team_name || 'T').charAt(0)}
                    </div>
                  )}
                  <div className="flex flex-col items-center text-center w-full min-w-0 gap-1">
                    <span className="text-[#0047CC] text-xs md:text-sm lg:text-base font-black uppercase tracking-[0.25em]">HIGHEST BIDDER</span>
                    <FitText
                      text={highestBid.team_name || ''}
                      maxPx={68}
                      vw={window.innerWidth < 1024 ? 7 : 3.6}
                      maxVh={17}
                      className="text-[#061E4E] font-black leading-[1.05] uppercase"
                    />
                  </div>
                </div>
              ) : (
                <span className="text-[#0047CC] text-sm md:text-base font-black uppercase tracking-[0.2em] italic animate-pulse">
                  AWAITING BID...
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      <style>{`
        @keyframes team-bounce {
          0%, 100% { transform: translateY(0); }
          50% { transform: translateY(-4px); }
        }
        .animate-team-bounce {
          animation: team-bounce 2.2s cubic-bezier(0.45, 0, 0.55, 1) infinite;
        }
      `}</style>

      {/* ── SPONSOR BAR (only if user has set sponsor) ── */}
      {(sponsorName || sponsorLogo) && (
        <div className="relative z-20 shrink-0 h-16 sm:h-20 md:h-24 lg:h-28 w-full bg-[#0047CC] grid grid-cols-[1fr_auto_1fr] items-center gap-3 sm:gap-5 px-4 sm:px-6 lg:px-8 shadow-lg">
          <div className="flex items-center justify-center">
            {sponsorLabel?.trim() && (
              <span className="text-white/80 text-xs sm:text-sm md:text-base font-black uppercase tracking-[0.25em] sm:tracking-[0.3em] text-center" style={{fontFamily:"'Noto Sans', 'Noto Sans Devanagari', sans-serif"}}>{sponsorLabel.trim()}</span>
            )}
          </div>
          <div className="flex items-center justify-center gap-3 sm:gap-5 md:gap-6 min-w-0">
            {sponsorLogo && <img src={sponsorLogo} alt={sponsorName || sponsorLabel || 'Sponsor'} className="max-h-12 sm:max-h-16 md:max-h-20 lg:max-h-24 w-auto object-contain shrink-0" />}
            {sponsorName && <span className="text-white font-black text-base sm:text-lg md:text-2xl lg:text-3xl leading-tight text-center whitespace-normal" style={{fontFamily:"'Noto Sans', 'Noto Sans Devanagari', sans-serif", letterSpacing:'0.03em'}}>{sponsorName}</span>}
          </div>
          <div />
        </div>
      )}
    </div>
  );
}
