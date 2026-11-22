// Floating "back to table of contents" button for blog posts. Shows only while the ToC itself is out of view: on narrow screens the ToC
// scrolls away with the content, on wide screens the sticky sidebar keeps it visible, so the button stays hidden there.
const btn = document.querySelector('.go-to-toc');
const toc = document.querySelector('.toc-sidebar');
if (btn && toc) {
  const observer = new IntersectionObserver(([entry]) => {
    btn.classList.toggle('visible', !entry.isIntersecting);
  });
  observer.observe(toc);
  btn.addEventListener('click', () => {
    toc.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
}
