function reveal(timeline, targets, at, { distance = 20, duration = .56, stagger = 0 } = {}) {
  timeline.fromTo(targets, { opacity: 0, y: distance }, {
    opacity: 1, y: 0, duration, stagger, clearProps: 'opacity,transform',
  }, at);
}

function buildScene(timeline, element, cinematic) {
  if (!cinematic) {
    reveal(timeline, element, 0, { distance: 9, duration: .27 });
    return;
  }

  switch (element.dataset.motion) {
    case 'intro':
      timeline.fromTo(element.querySelector('h1'), { y: 21, clipPath: 'inset(0 0 100% 0)' }, {
        y: 0, clipPath: 'inset(0 0 0% 0)', duration: .72, clearProps: 'transform,clipPath',
      });
      reveal(timeline, element.querySelector('p'), .24, { distance: 13, duration: .47 });
      break;
    case 'map':
      reveal(timeline, element, .12, { distance: 28, duration: .72 });
      timeline.fromTo(element.querySelector('.map-world img'), { scale: 1.05 }, {
        scale: 1, duration: .74, clearProps: 'transform',
      }, .12);
      reveal(timeline, element.querySelectorAll('.map-marker .marker-count'), .31, { distance: 10, duration: .41, stagger: .06 });
      reveal(timeline, element.querySelectorAll('.map-marker .marker-label'), .46, { distance: 7, duration: .37, stagger: .05 });
      break;
    case 'campuses':
      reveal(timeline, element, .19, { distance: 24, duration: .59 });
      reveal(timeline, element.querySelectorAll('.campus-option:not([hidden])'), .28, { distance: 11, duration: .4, stagger: .045 });
      break;
    case 'metrics':
    case 'evidence':
      reveal(timeline, element.children, 0, { distance: 19, stagger: .075 });
      break;
    default:
      reveal(timeline, element, 0);
  }
}

function startMotion() {
  const { gsap, ScrollTrigger } = window;
  if (!gsap || !ScrollTrigger) return;

  gsap.registerPlugin(ScrollTrigger);
  const main = document.querySelector('main');
  const scenes = [...main.querySelectorAll('[data-motion]')];
  const media = gsap.matchMedia();

  media.add({
    allowed: '(prefers-reduced-motion: no-preference)',
    cinematic: '(min-width: 711px) and (hover: hover) and (pointer: fine)',
  }, (context) => {
    const { allowed, cinematic } = context.conditions;
    if (!allowed) return;

    const played = new WeakSet();
    const triggers = new Map();
    const playing = new Map();
    let frame = 0;

    if (cinematic) {
      main.classList.add('has-map-sweep');
      gsap.fromTo('.map-light', { xPercent: 0 }, {
        xPercent: 322,
        ease: 'none',
        scrollTrigger: { trigger: '.campus-layout', start: 'clamp(top 80%)', end: 'center 34%', scrub: .42 },
      });
    }

    context.add('playScene', (element) => {
      if (played.has(element)) return;
      played.add(element);
      if (element.contains(document.activeElement) || element.getBoundingClientRect().bottom <= 0) return;

      const timeline = gsap.timeline({
        defaults: { ease: cinematic ? 'power3.out' : 'power2.out' },
        onComplete: () => playing.delete(element),
      });
      playing.set(element, timeline);
      buildScene(timeline, element, cinematic);
    });

    context.add('updateScenes', () => {
      for (const element of scenes) {
        if (element.closest('[hidden]')) {
          triggers.get(element)?.kill();
          triggers.delete(element);
          playing.get(element)?.progress(1);
        } else if (!played.has(element) && !triggers.has(element)) {
          if (element.getBoundingClientRect().top < window.innerHeight) {
            context.playScene(element);
          } else {
            triggers.set(element, ScrollTrigger.create({
              trigger: element, start: 'top bottom+=20px', once: true,
              onEnter: () => context.playScene(element),
            }));
          }
        }
      }
      ScrollTrigger.refresh();
    });

    const schedule = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        context.updateScenes();
      });
    };
    const keepFocusVisible = ({ target }) => {
      for (const [element, timeline] of playing) {
        if (element.contains(target)) timeline.progress(1);
      }
    };
    const layout = new ResizeObserver(schedule);
    const visibility = new MutationObserver(schedule);
    layout.observe(main);
    visibility.observe(main, { subtree: true, attributeFilter: ['hidden'] });
    main.addEventListener('focusin', keepFocusVisible);
    context.updateScenes();

    return () => {
      cancelAnimationFrame(frame);
      layout.disconnect();
      visibility.disconnect();
      main.removeEventListener('focusin', keepFocusVisible);
      main.classList.remove('has-map-sweep');
    };
  });
}

document.addEventListener('DOMContentLoaded', startMotion, { once: true });
