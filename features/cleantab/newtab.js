/* Clean New Tab: a blank page with an optional custom wallpaper. */
(function () {
  'use strict';

  var uploadBtn = document.getElementById('upload-btn');
  var clearBtn = document.getElementById('clear-btn');
  var imageUpload = document.getElementById('image-upload');
  var backgroundContainer = document.getElementById('background-container');

  function showGradient() {
    backgroundContainer.style.backgroundImage = '';
    backgroundContainer.classList.remove('has-image');
    document.body.classList.remove('has-custom-bg');
    document.body.classList.add('show-gradient');
    clearBtn.hidden = true;
  }

  function showImage(dataUrl) {
    backgroundContainer.style.backgroundImage = 'url(' + dataUrl + ')';
    backgroundContainer.classList.add('has-image');
    document.body.classList.add('has-custom-bg');
    document.body.classList.remove('show-gradient');
    clearBtn.hidden = false;
  }

  function render() {
    Promise.all([UEStore.get('cleantab'), UEStore.getWallpaper()])
      .then(function (results) {
        var settings = results[0];
        var wallpaper = results[1];
        if (settings.enabled && wallpaper) showImage(wallpaper);
        else showGradient();
      });
  }

  uploadBtn.addEventListener('click', function () { imageUpload.click(); });

  imageUpload.addEventListener('change', function (event) {
    var file = event.target.files[0];
    if (!file || !file.type.startsWith('image/')) return;
    var reader = new FileReader();
    reader.onload = function (e) {
      var dataUrl = e.target.result;
      UEStore.setWallpaper(dataUrl)
        .then(function () { return UEStore.set('cleantab', { enabled: true }); })
        .then(function () { showImage(dataUrl); })
        .catch(function (err) {
          console.error('[UtilityExtension] could not save wallpaper:', err);
        });
    };
    reader.readAsDataURL(file);
    // Allow re-selecting the same file after a clear.
    imageUpload.value = '';
  });

  clearBtn.addEventListener('click', function () {
    UEStore.clearWallpaper().then(showGradient);
  });

  UEStore.subscribe('cleantab', render);
  chrome.storage.onChanged.addListener(function (changes, area) {
    if (area === 'local' && changes[UEStore.WALLPAPER_KEY]) render();
  });

  render();
})();
