import { BrandMark } from "./brand-mark";

/**
 * Opening intro: the AccuLedger logo reveal plays once per browser session when the site is opened.
 * No React state: a tiny script in <head> (INTRO_HEAD_SCRIPT) decides before the first paint whether it plays,
 * so the page never flashes underneath; the script after the overlay (INTRO_RUN_SCRIPT) plays it and fades it out.
 * Everyone sees it once per browser session (a new tab or window plays it again). People who ask for reduced motion
 * see the still logo for 1.6 s instead of the animation; data saver and slow connections get the smaller 720p file.
 * Skipped only for a second page load in the same session, a buyer's bill link (/b/…) and no JavaScript.
 * The video (intro-v2, 6.1 s) is the logo reveal cut before its last 1.7 s and faded out into the page colour.
 * Muted (browsers block sound on autoplay; the web files carry no audio). Tap, Skip or Esc ends it at once.
 * A skipped <source> (the phone file on a desktop) can fire "error": only the last source failing with no source left
 * (networkState 3), an error on the video itself, or no playback within 2.5 s switches to the static logo.
 */
export const INTRO_HEAD_SCRIPT = `(function(){var d=document.documentElement;try{var skip=location.pathname.indexOf('/b/')===0||sessionStorage.getItem('al-intro')==='seen';d.setAttribute('data-intro',skip?'skip':'play');if(matchMedia('(prefers-reduced-motion: reduce)').matches)d.setAttribute('data-intro-still','')}catch(e){d.setAttribute('data-intro','skip')}})();`;

const INTRO_RUN_SCRIPT = `(function(){var d=document.documentElement,el=document.getElementById('al-intro'),v=document.getElementById('al-intro-video');if(!el||!v||d.getAttribute('data-intro')!=='play')return;try{sessionStorage.setItem('al-intro','seen')}catch(e){}d.classList.add('al-intro-lock');var done=false,started=false;function end(){if(done)return;done=true;el.setAttribute('data-state','out');d.classList.remove('al-intro-lock');setTimeout(function(){d.setAttribute('data-intro','done');try{v.pause()}catch(e){}},450)}function fallback(){if(done||started)return;el.setAttribute('data-state','fallback');setTimeout(end,1400)}if(d.hasAttribute('data-intro-still')){el.setAttribute('data-state','fallback');setTimeout(end,1600);var s0=document.getElementById('al-intro-skip');if(s0)s0.addEventListener('click',end);el.addEventListener('click',end);return}v.addEventListener('playing',function(){started=true});v.addEventListener('ended',end);var srcs=v.getElementsByTagName('source'),last=srcs[srcs.length-1];if(last)last.addEventListener('error',function(){if(v.networkState===3)fallback()});v.addEventListener('error',fallback);var p;try{p=v.play()}catch(e){fallback()}if(p&&p.catch)p.catch(fallback);setTimeout(fallback,2500);setTimeout(end,10000);var s=document.getElementById('al-intro-skip');if(s){s.addEventListener('click',end);try{s.focus({preventScroll:true})}catch(e){}}el.addEventListener('click',function(e){if(e.target!==s)end()});document.addEventListener('keydown',function k(e){if(e.key==='Escape'){end();document.removeEventListener('keydown',k)}})})();`;

export function IntroSplash() {
  return (
    <>
      <div id="al-intro" suppressHydrationWarning>
        <video id="al-intro-video" muted playsInline preload="none" disablePictureInPicture aria-hidden="true" tabIndex={-1}>
          <source src="/intro/intro-v2-720.mp4" type="video/mp4" media="(max-width: 900px)" />
          <source src="/intro/intro-v2-1080.mp4" type="video/mp4" />
        </video>
        <div className="al-intro-fallback" aria-hidden="true">
          <BrandMark size={96} />
          <span className="al-intro-word">ACCULEDGER</span>
          <span className="al-intro-tag">Beyond numbers. Built on trust.</span>
        </div>
        <span className="sr-only">AccuLedger is opening</span>
        <button id="al-intro-skip" type="button">Skip intro</button>
      </div>
      <script dangerouslySetInnerHTML={{ __html: INTRO_RUN_SCRIPT }} />
    </>
  );
}
