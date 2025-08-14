/**
 * scrape_udyam.js
 *
 * Usage:
 *   npm init -y
 *   npm i puppeteer
 *   node scrape_udyam.js          # headless
 *   node scrape_udyam.js --no-headless    # open browser so you can see what's happening
 *   node scrape_udyam.js --no-headless --manual
 *
 * If you pass --manual the script will pause after page load and let you
 * manually complete OTP/Aadhaar flows; press Enter in terminal to continue scraping.
 */

const fs = require('fs');
const puppeteer = require('puppeteer');

(async () => {
  const args = process.argv.slice(2);
  const headless = !args.includes('--no-headless');
  const manual = args.includes('--manual');

  const browser = await puppeteer.launch({
    headless,
    defaultViewport: { width: 1280, height: 900 },
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  const page = await browser.newPage();

  const url = 'https://udyamregistration.gov.in/UdyamRegistration.aspx';
  console.log('Navigating to', url);
  await page.goto(url, { waitUntil: 'networkidle2', timeout: 60000 });

  // Wait a bit for dynamic content
    await new Promise(resolve => setTimeout(resolve, 1500));

  if (manual) {
    console.log('\n--- MANUAL MODE ---');
    console.log('The browser is open. If the form requires OTP/Aadhaar interaction, please complete it now.');
    console.log('When done, return to this terminal and press ENTER to continue scraping.');
    await new Promise(resolve => {
      process.stdin.resume();
      process.stdin.once('data', () => {
        process.stdin.pause();
        resolve();
      });
    });
  }

  // Evaluate in page context to extract fields and scripts
  const result = await page.evaluate(() => {
    // helper to find label for element
    function findLabel(el) {
      try {
        // if element has id, prefer label[for=id]
        if (el.id) {
          const lab = document.querySelector(`label[for="${el.id}"]`);
          if (lab) return lab.innerText.trim();
        }
        // check closest label parent
        const parentLabel = el.closest('label');
        if (parentLabel) return parentLabel.innerText.trim();
        // otherwise check previous sibling label
        let prev = el.previousElementSibling;
        while (prev) {
          if (prev.tagName.toLowerCase() === 'label') return prev.innerText.trim();
          prev = prev.previousElementSibling;
        }
        // fallback: check aria-label or placeholder
        if (el.getAttribute('aria-label')) return el.getAttribute('aria-label').trim();
        if (el.placeholder) return el.placeholder.trim();
      } catch (e) { /* ignore */ }
      return '';
    }

    // Capture inputs / selects / textareas / buttons
    const elements = Array.from(document.querySelectorAll('input, select, textarea, button'));
    const fields = elements.map(el => {
      const tag = el.tagName.toLowerCase();
      const type = tag === 'select' ? 'select' : (tag === 'textarea' ? 'textarea' : el.getAttribute('type') || 'text');
      const id = el.id || null;
      const name = el.name || null;
      const label = findLabel(el) || '';
      const required = el.required || el.getAttribute('aria-required') === 'true' || el.hasAttribute('data-val-required') || false;
      const pattern = el.getAttribute('pattern') || el.getAttribute('data-val-regex-pattern') || null;
      const maxlength = el.getAttribute('maxlength') || null;
      const minlength = el.getAttribute('minlength') || null;
      const placeholder = el.placeholder || null;
      const value = el.value || null;
      const disabled = el.disabled || null;
      const visibility = (getComputedStyle(el).display === 'none' || getComputedStyle(el).visibility === 'hidden') ? 'hidden' : 'visible';
      // event handler attributes (onchange, oninput, onclick etc.)
      const handlers = {};
      ['onchange','oninput','onclick','onblur','onfocus','onsubmit'].forEach(h => {
        if (el.getAttribute && el.getAttribute(h)) handlers[h] = el.getAttribute(h);
      });

      let options = null;
      if (tag === 'select') {
        options = Array.from(el.options || []).map(o => ({ value: o.value, label: o.text, selected: o.selected }));
      }

      return {
        tag,
        type,
        id,
        name,
        label,
        placeholder,
        required,
        pattern,
        minlength,
        maxlength,
        value,
        disabled,
        visibility,
        handlers,
        options,
        outerHTML: el.outerHTML ? el.outerHTML.slice(0, 400) : null // short preview
      };
    });

    // Get inline script text contents
    const scripts = Array.from(document.scripts).map(s => s.innerText || '').filter(t => t.trim().length > 0);

    // Try to extract regex-like literals / common validation patterns from scripts
    const regexHints = new Set();
    const regexSearch = /\/[^\n\/]+\/[gimuy]*/g;
    const stringPatternSearch = /pattern\s*[:=]\s*["'`]([^"'`]{3,200})["'`]/gi;
    const commonPatterns = [/Aadhaar/i, /PAN/i, /[A-Za-z]{5}[0-9]{4}[A-Za-z]{1}/, /\d{12}/];

    scripts.forEach(txt => {
      // regex literal matches
      let m;
      while ((m = regexSearch.exec(txt)) !== null) {
        regexHints.add(m[0]);
      }
      // string-specified pattern matches
      while ((m = stringPatternSearch.exec(txt)) !== null) {
        regexHints.add(m[1]);
      }
      // naive scan for PAN/Aadhaar common forms
      commonPatterns.forEach(pat => {
        if (pat.test(txt)) regexHints.add(pat.toString());
      });
    });

    // Also try to find validation data-attributes elsewhere
    const dataValidationAttrs = [];
    Array.from(document.querySelectorAll('[data-val-regex-pattern],[data-val-regex]')).forEach(el => {
      dataValidationAttrs.push({
        selector: el.tagName.toLowerCase() + (el.name ? `[name="${el.name}"]` : (el.id ? `#${el.id}` : '')),
        dataAttributes: {
          'data-val-regex-pattern': el.getAttribute('data-val-regex-pattern'),
          'data-val-regex': el.getAttribute('data-val-regex'),
        }
      });
    });

    // Return a compact object
    return {
      url: location.href,
      timestamp: new Date().toISOString(),
      fields,
      scriptCount: scripts.length,
      regexHints: Array.from(regexHints).slice(0, 200),
      dataValidationAttrs,
    };
  });

  // Save the JSON schema result
  const outPath = 'udyam_schema.json';
  fs.writeFileSync(outPath, JSON.stringify(result, null, 2), 'utf8');
  console.log(`Scrape complete — saved to ${outPath}`);
  console.log(`Found ${result.fields.length} form elements and ${result.scriptCount} script blocks.`);

  await browser.close();
})();
