const dock = document.querySelector('.mobile-dock');
const observed = [document.querySelector('.hero-nav .nav-cta'), document.querySelector('#hileia-form'), document.querySelector('.closing')];
const visible = new Set();
const observer = new IntersectionObserver(entries => {
  for (const entry of entries) {
    if (entry.isIntersecting) visible.add(entry.target);
    else visible.delete(entry.target);
  }
  dock.hidden = visible.size > 0;
}, { threshold: .1 });
observed.forEach(element => observer.observe(element));
