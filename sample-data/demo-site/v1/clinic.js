// ClinicBook – synthetic appointment-booking form used to evaluate the agent (selects, dates, checkboxes).
function onBook(event) {
  event.preventDefault();
  const name = document.getElementById('patientName').value.trim();
  const dept = document.getElementById('department').value;
  const date = document.getElementById('apptDate').value;
  const consent = document.getElementById('consent').checked;
  const msg = document.getElementById('bookingMessage');
  if (!name) { msg.textContent = 'Patient name is required'; return; }
  if (!dept) { msg.textContent = 'Please select a department'; return; }
  if (!consent) { msg.textContent = 'Please accept the clinic terms'; return; }
  msg.textContent = 'Appointment confirmed for ' + name + ' in ' + dept + (date ? ' on ' + date : '');
}
