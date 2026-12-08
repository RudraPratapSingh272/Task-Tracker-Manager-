(function () {
  'use strict';
  document.addEventListener('DOMContentLoaded', () => {
    FG.qs('#profileForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      try {
        await FG.api('profile.save', { body: { name: f.name.value, email: f.email.value, phone: f.phone.value, designation: f.designation.value, email_notifications: f.email_notifications.checked ? 1 : 0 } });
        FG.toast('Profile saved');
      } catch (err) { FG.toast(err.message, 'error'); }
    });
    FG.qs('#pwForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      if (f.new.value !== f.confirm.value) { FG.toast('New passwords do not match', 'error'); return; }
      try { await FG.api('profile.password', { body: { current: f.current.value, new: f.new.value } }); f.reset(); FG.toast('Password updated'); }
      catch (err) { FG.toast(err.message, 'error'); }
    });
  });
})();
