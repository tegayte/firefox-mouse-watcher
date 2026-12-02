/* ==========================================
   TRANSLATION TRACKER + FIXED PERCENT LOG

   B = родительский блок; имя человека — в примечании к B
   D = подтема
   E = количество заданий
   F = галочка перевода
   G = согласование (скрипт её не меняет)
   H = количество ошибок
   I = процент правильных ответов

   LOG          — журнал переводов
   CURRENT WEEK — недельная история переводов и проценты за всё время
   PERCENT LOG  — сохранённые проценты
   ========================================== */

const CONFIG = {
  BLOCK_COL: 2,
  SUBTOPIC_COL: 4,
  QUANTITY_COL: 5,
  CHECKBOX_COL: 6,
  ERRORS_COL: 8,
  PERCENT_COL: 9,

  FIRST_ROW: 2,

  LOG_NAME: 'LOG',
  STATS_NAME: 'CURRENT WEEK',
  PERCENT_LOG_NAME: 'PERCENT LOG',

  SKIP_SHEETS: [
    'LOG',
    'CURRENT WEEK',
    'Stats',
    'Сделать',
    'Remember',
    'PERCENT LOG',
    'История'          // лист истории статистики TestBor (см. часть «TESTBOR STATS» ниже)
  ],

  MAX_ROWS_PER_EDIT: 500
};


/* ---------- MENU ---------- */

// Одна onOpen на весь проект: меню «Переводы» и меню «TestBor».
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Переводы')
    .addItem('Синхронизировать галочки на листе', 'setupCheckboxes')
    .addItem('Синхронизировать галочки в выделении', 'setupCheckboxesSelection')
    .addItem('Обновить Current Week и статистику', 'updateWeeklyStats')
    .addSeparator()
    .addItem('Сохранить проценты в лог', 'savePercentagesToLog')
    .addItem('Удалить лог процента для выбранной строки', 'deleteSelectedPercentLog')
    .addSeparator()
    .addItem('Убрать галочку и удалить из лога', 'undoSelected')
    .addToUi();

  tbAddMenu();
}


/* ---------- CHECKBOXES ---------- */

function setupCheckboxes() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getActiveSheet();

  if (CONFIG.SKIP_SHEETS.includes(sheet.getName())) {
    throw new Error('Выбери лист класса.');
  }

  const lastRow = sheet.getLastRow();
  if (lastRow < CONFIG.FIRST_ROW) return;

  const result = syncCheckboxes_(sheet, CONFIG.FIRST_ROW, lastRow);

  ss.toast(
    `Добавлено: ${result.added}. ` +
    `Убрано лишних: ${result.removed}. ` +
    `Пропущено: ${result.skipped}.`
  );
}


/* Синхронизация только по выделенным строкам (можно несколько областей через Ctrl). */
function setupCheckboxesSelection() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getActiveSheet();

  if (CONFIG.SKIP_SHEETS.includes(sheet.getName())) {
    throw new Error('Выбери лист класса.');
  }

  const rangeList = sheet.getActiveRangeList();
  if (!rangeList) {
    throw new Error('Выдели строки, которые нужно синхронизировать.');
  }

  const lastRow = sheet.getLastRow();
  const total = { added: 0, removed: 0, skipped: 0 };

  rangeList.getRanges().forEach(range => {
    const row1 = Math.max(range.getRow(), CONFIG.FIRST_ROW);
    const row2 = Math.min(range.getLastRow(), lastRow);

    if (row2 < row1) return;

    const result = syncCheckboxes_(sheet, row1, row2);
    total.added += result.added;
    total.removed += result.removed;
    total.skipped += result.skipped;
  });

  ss.toast(
    `Добавлено: ${total.added}. ` +
    `Убрано лишних: ${total.removed}. ` +
    `Пропущено: ${total.skipped}.`
  );
}


function syncCheckboxes_(sheet, row1, row2) {
  const count = row2 - row1 + 1;
  const result = { added: 0, removed: 0, skipped: 0 };

  if (count <= 0) return result;

  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const log = getLog();

  // Загружаем существующие записи LOG.
  const loggedTopics = new Set();
  const logLastRow = log.getLastRow();

  if (logLastRow >= 2) {
    const logData = log.getRange(2, 2, logLastRow - 1, 3)
      .getValues();

    logData.forEach(record => {
      const className = String(record[0] || '').trim();
      const block = String(record[1] || '').trim();
      const subtopic = String(record[2] || '').trim();

      loggedTopics.add(JSON.stringify([
        className,
        block,
        subtopic
      ]));
    });
  }

  const values = sheet.getRange(
    row1,
    CONFIG.SUBTOPIC_COL,
    count,
    CONFIG.CHECKBOX_COL - CONFIG.SUBTOPIC_COL + 1
  ).getValues();

  const validations = sheet.getRange(
    row1,
    CONFIG.CHECKBOX_COL,
    count,
    1
  ).getDataValidations();

  const quantityIndex = CONFIG.QUANTITY_COL - CONFIG.SUBTOPIC_COL;
  const checkboxIndex = CONFIG.CHECKBOX_COL - CONFIG.SUBTOPIC_COL;

  const insertRows = [];
  const removeRows = [];

  values.forEach((rowValues, index) => {
    const row = row1 + index;

    const title = String(rowValues[0] || '').trim();
    const quantity = rowValues[quantityIndex];
    const checkbox = rowValues[checkboxIndex];

    const eligible =
      title !== '' &&
      typeof quantity === 'number' &&
      Number.isFinite(quantity) &&
      quantity > 0;

    if (!eligible) {
      result.skipped++;
      return;
    }

    const parent = findParent(sheet, row);

    if (!parent.name) {
      result.skipped++;
      return;
    }

    const key = JSON.stringify([
      sheet.getName(),
      parent.name,
      title
    ]);

    const alreadyTranslated = loggedTopics.has(key);

    const validation = validations[index][0];
    const hasCheckbox =
      validation &&
      validation.getCriteriaType() ===
        SpreadsheetApp.DataValidationCriteria.CHECKBOX;

    if (alreadyTranslated) {
      // Подтема уже есть в LOG — убираем чекбокс.
      if (hasCheckbox || typeof checkbox === 'boolean') {
        removeRows.push(row);
      }
    } else {
      // Подтемы нет в LOG — добавляем чекбокс.
      if (!hasCheckbox) {
        insertRows.push(row);
      }
    }
  });

  if (removeRows.length) {
    const ranges = runsA1_(removeRows, CONFIG.CHECKBOX_COL);

    sheet.getRangeList(ranges).removeCheckboxes();
    sheet.getRangeList(ranges).clearContent();

    result.removed = removeRows.length;
  }

  if (insertRows.length) {
    sheet.getRangeList(
      runsA1_(insertRows, CONFIG.CHECKBOX_COL)
    ).insertCheckboxes();

    result.added = insertRows.length;
  }

  return result;
}


function runsA1_(rows, col) {
  if (!rows.length) return [];

  const letter = columnToLetter_(col);
  const sortedRows = Array.from(new Set(rows)).sort((a, b) => a - b);
  const ranges = [];

  let start = sortedRows[0];
  let previous = start;

  for (let i = 1; i <= sortedRows.length; i++) {
    const current = sortedRows[i];

    if (current !== previous + 1) {
      ranges.push(
        start === previous
          ? `${letter}${start}`
          : `${letter}${start}:${letter}${previous}`
      );
      start = current;
    }

    previous = current;
  }

  return ranges;
}


function columnToLetter_(column) {
  let result = '';
  let value = column;

  while (value > 0) {
    const remainder = (value - 1) % 26;
    result = String.fromCharCode(65 + remainder) + result;
    value = Math.floor((value - 1) / 26);
  }

  return result;
}


/* ---------- EDIT HANDLER ---------- */

function onEdit(e) {
  if (!e || !e.range) return;

  const range = e.range;
  const sheet = range.getSheet();

  if (CONFIG.SKIP_SHEETS.includes(sheet.getName())) return;

  const firstColumn = range.getColumn();
  const lastColumn = range.getLastColumn();

  const changedSubtopicOrQuantity =
    firstColumn <= CONFIG.QUANTITY_COL &&
    lastColumn >= CONFIG.SUBTOPIC_COL;

  if (changedSubtopicOrQuantity) {
    const firstRow = Math.max(range.getRow(), CONFIG.FIRST_ROW);
    const lastRow = range.getLastRow();

    if (
      lastRow >= firstRow &&
      lastRow - firstRow + 1 <= CONFIG.MAX_ROWS_PER_EDIT
    ) {
      try {
        syncCheckboxes_(sheet, firstRow, lastRow);
      } catch (error) {
        console.error(error);
      }
    }

    return;
  }

  if (range.getColumn() !== CONFIG.CHECKBOX_COL) return;
  if (range.getNumRows() !== 1 || range.getNumColumns() !== 1) return;
  if (range.getRow() < CONFIG.FIRST_ROW) return;
  if (e.value !== 'TRUE') return;

  handleTranslationCheckbox_(sheet, range);
}


function handleTranslationCheckbox_(sheet, range) {
  const lock = LockService.getDocumentLock();

  if (!lock.tryLock(10000)) {
    SpreadsheetApp.getActive().toast('Таблица занята. Попробуй ещё раз.');
    return;
  }

  try {
    const row = range.getRow();

    const subtopic = sheet
      .getRange(row, CONFIG.SUBTOPIC_COL)
      .getDisplayValue()
      .trim();

    const quantity = sheet
      .getRange(row, CONFIG.QUANTITY_COL)
      .getValue();

    if (
      !subtopic ||
      quantity === '' ||
      !Number.isFinite(Number(quantity))
    ) {
      range.setValue(false);
      throw new Error('Нет названия подтемы или количества заданий.');
    }

    const parent = findParent(sheet, row);

    if (!parent.name) {
      range.setValue(false);
      throw new Error('Не удалось найти родительский блок в B.');
    }

    if (!parent.person) {
      range.setValue(false);
      throw new Error(
        `В примечании блока «${parent.name}» не указано имя человека.`
      );
    }

    const key = makeTranslationKey_(sheet, row);
    const log = getLog();

    const existingRows = findLogRows_(
      log,
      key,
      sheet.getName(),
      parent.name,
      subtopic
    );

    if (existingRows.length) {
      SpreadsheetApp.getActive().toast(
        'Эта подтема уже зарегистрирована.'
      );
      return;
    }

    log.appendRow([
      new Date(),
      sheet.getName(),
      parent.name,
      subtopic,
      parent.person,
      Number(quantity),
      row,
      key
    ]);

    log.getRange(log.getLastRow(), 1)
      .setNumberFormat('dd.MM.yyyy HH:mm:ss');

    updateWeeklyStats();

    SpreadsheetApp.getActive().toast(
      `Записано: ${parent.person}`
    );

  } catch (error) {
    console.error(error);
    SpreadsheetApp.getActive().toast(error.message);
  } finally {
    lock.releaseLock();
  }
}


/* ---------- PERSON / PARENT ---------- */

function findParent(sheet, row) {
  const cell = sheet.getRange(row, CONFIG.BLOCK_COL);
  const mergedRanges = cell.getMergedRanges();
  const topRow = mergedRanges.length ? mergedRanges[0].getRow() : row;
  const parentCell = sheet.getRange(topRow, CONFIG.BLOCK_COL);

  const note = (parentCell.getNote() || '').trim();

  return {
    name: parentCell.getDisplayValue().trim(),
    person: note,
    translator: note
  };
}


/* ---------- TRANSLATION LOG ---------- */

function getLog() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let log = ss.getSheetByName(CONFIG.LOG_NAME);

  if (!log) {
    log = ss.insertSheet(CONFIG.LOG_NAME);

    log.appendRow([
      'Timestamp',
      'Class',
      'Block',
      'Subtopic',
      'Person',
      'Quantity',
      'Source Row',
      'Unique Key'
    ]);

    log.setFrozenRows(1);
    log.getRange('A:A').setNumberFormat('dd.MM.yyyy HH:mm:ss');
    log.hideSheet();
  }

  return log;
}


function makeTranslationKey_(sheet, row) {
  return `S${sheet.getSheetId()}_R${row}`;
}


function findLogRows_(log, key, className, block, subtopic) {
  const lastRow = log.getLastRow();
  if (lastRow < 2) return [];

  const data = log.getRange(2, 2, lastRow - 1, 7).getValues();
  const found = [];

  for (let i = 0; i < data.length; i++) {
    const record = data[i];

    // Совпадение только по теме (класс + блок + подтема),
    // номер строки не учитываем — он меняется при переносе строк.
    const sameTopic =
      subtopic &&
      String(record[0]).trim() === className &&
      String(record[1]).trim() === block &&
      String(record[2]).trim() === subtopic;

    if (sameTopic) {
      found.push(i + 2);
    }
  }

  return found;
}


/* ---------- UNDO TRANSLATION ---------- */

function undoSelected() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getActiveSheet();

  if (CONFIG.SKIP_SHEETS.includes(sheet.getName())) {
    SpreadsheetApp.getUi().alert('Выбери строку на листе класса.');
    return;
  }

  const activeRange = sheet.getActiveRange();

  if (!activeRange) {
    SpreadsheetApp.getUi().alert('Выбери строку.');
    return;
  }

  const row = activeRange.getRow();

  if (row < CONFIG.FIRST_ROW) {
    SpreadsheetApp.getUi().alert('Выбери строку с подтемой.');
    return;
  }

  const key = makeTranslationKey_(sheet, row);
  const log = getLog();
  const subtopic = sheet
    .getRange(row, CONFIG.SUBTOPIC_COL)
    .getDisplayValue()
    .trim();

  const parent = findParent(sheet, row);

  const logRows = findLogRows_(
    log,
    key,
    sheet.getName(),
    parent.name,
    subtopic
  );

  if (!logRows.length) {
    SpreadsheetApp.getUi().alert('Запись перевода не найдена.');
    return;
  }

  const ui = SpreadsheetApp.getUi();
  const answer = ui.alert(
    'Отмена регистрации',
    `Удалить регистрацию строки ${row} на листе «${sheet.getName()}»?`,
    ui.ButtonSet.YES_NO
  );

  if (answer !== ui.Button.YES) return;

  const lock = LockService.getDocumentLock();
  lock.waitLock(10000);

  try {
    logRows
      .sort((a, b) => b - a)
      .forEach(logRow => log.deleteRow(logRow));

    sheet.getRange(row, CONFIG.CHECKBOX_COL).setValue(false);
    updateWeeklyStats();

    ss.toast('Регистрация отменена.');
  } finally {
    lock.releaseLock();
  }
}


/* ---------- SAVE FIXED PERCENTAGES ---------- */

function savePercentagesToLog() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getActiveSheet();

  if (CONFIG.SKIP_SHEETS.includes(sheet.getName())) {
    SpreadsheetApp.getUi().alert('Выбери лист класса.');
    return;
  }

  const lastRow = sheet.getLastRow();

  if (lastRow < CONFIG.FIRST_ROW) {
    ss.toast('На листе нет строк для расчёта.');
    return;
  }

  const lock = LockService.getDocumentLock();

  if (!lock.tryLock(10000)) {
    ss.toast('Таблица занята. Попробуй ещё раз.');
    return;
  }

  try {
    const percentLog = getPercentLog_();
    const savedKeys = getSavedPercentKeys_(percentLog);

    const firstRow = CONFIG.FIRST_ROW;
    const rowCount = lastRow - firstRow + 1;

    const topics = sheet.getRange(
      firstRow,
      CONFIG.SUBTOPIC_COL,
      rowCount,
      1
    ).getDisplayValues();

    const tasksValues = sheet.getRange(
      firstRow,
      CONFIG.QUANTITY_COL,
      rowCount,
      1
    ).getValues();

    const errorsValues = sheet.getRange(
      firstRow,
      CONFIG.ERRORS_COL,
      rowCount,
      1
    ).getValues();

    const records = [];
    const percentCells = [];
    let skippedExisting = 0;
    let skippedInvalid = 0;

    for (let index = 0; index < rowCount; index++) {
      const row = firstRow + index;
      const subtopic = String(topics[index][0] || '').trim();
      const tasksRaw = tasksValues[index][0];
      const errorsRaw = errorsValues[index][0];

      if (!subtopic || tasksRaw === '' || errorsRaw === '') continue;

      const tasks = Number(tasksRaw);
      const errors = Number(errorsRaw);

      if (
        !Number.isFinite(tasks) ||
        !Number.isFinite(errors) ||
        tasks <= 0 ||
        errors < 0 ||
        errors > tasks
      ) {
        skippedInvalid++;
        continue;
      }

      const parent = findParent(sheet, row);

      if (!parent.name || !parent.person) {
        skippedInvalid++;
        continue;
      }

      const key = makePercentKey_(
        sheet,
        parent.person,
        parent.name,
        subtopic
      );

      if (savedKeys.has(key)) {
        skippedExisting++;
        continue;
      }

      const percent = (tasks - errors) / tasks;

      records.push([
        new Date(),
        parent.person,
        sheet.getName(),
        parent.name,
        subtopic,
        tasks,
        errors,
        percent,
        row,
        key
      ]);

      percentCells.push({ row, percent });
      savedKeys.add(key);
    }

    percentCells.forEach(item => {
      const cell = sheet.getRange(item.row, CONFIG.PERCENT_COL);
      cell.setValue(item.percent);
      cell.setNumberFormat('0%');
    });

    if (records.length) {
      percentLog.getRange(
        percentLog.getLastRow() + 1,
        1,
        records.length,
        records[0].length
      ).setValues(records);

      percentLog.getRange('A:A')
        .setNumberFormat('dd.MM.yyyy HH:mm:ss');
      percentLog.getRange('H:H')
        .setNumberFormat('0%');
    }

    updateWeeklyStats();

    ss.toast(
      `Сохранено: ${records.length}. ` +
      `Уже было в логе: ${skippedExisting}. ` +
      `Пропущено из-за данных: ${skippedInvalid}.`
    );

  } finally {
    lock.releaseLock();
  }
}


/* ---------- DELETE SAVED PERCENT ---------- */

function deleteSelectedPercentLog() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getActiveSheet();

  if (CONFIG.SKIP_SHEETS.includes(sheet.getName())) {
    SpreadsheetApp.getUi().alert('Выбери строку на листе класса.');
    return;
  }

  const activeRange = sheet.getActiveRange();

  if (!activeRange || activeRange.getRow() < CONFIG.FIRST_ROW) {
    SpreadsheetApp.getUi().alert('Выбери строку с подтемой.');
    return;
  }

  const row = activeRange.getRow();
  const subtopic = sheet
    .getRange(row, CONFIG.SUBTOPIC_COL)
    .getDisplayValue()
    .trim();
  const parent = findParent(sheet, row);

  if (!subtopic || !parent.name || !parent.person) {
    SpreadsheetApp.getUi().alert(
      'Не удалось определить человека, блок или подтему в выбранной строке.'
    );
    return;
  }

  const log = getPercentLog_();
  const key = makePercentKey_(
    sheet,
    parent.person,
    parent.name,
    subtopic
  );

  const rows = findPercentLogRows_(log, key);

  if (!rows.length) {
    SpreadsheetApp.getUi().alert('Сохранённый процент для этой темы не найден.');
    return;
  }

  const answer = SpreadsheetApp.getUi().alert(
    'Удалить процент из лога?',
    `Удалить сохранённый процент для «${subtopic}» (${parent.person})? ` +
    'Значение в I тоже будет очищено.',
    SpreadsheetApp.getUi().ButtonSet.YES_NO
  );

  if (answer !== SpreadsheetApp.getUi().Button.YES) return;

  const lock = LockService.getDocumentLock();
  lock.waitLock(10000);

  try {
    rows
      .sort((a, b) => b - a)
      .forEach(logRow => log.deleteRow(logRow));

    sheet.getRange(row, CONFIG.PERCENT_COL).clearContent();
    updateWeeklyStats();

    ss.toast('Процент удалён из лога и из ячейки I.');
  } finally {
    lock.releaseLock();
  }
}


/* ---------- PERCENT LOG ---------- */

function getPercentLog_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let log = ss.getSheetByName(CONFIG.PERCENT_LOG_NAME);

  if (!log) {
    log = ss.insertSheet(CONFIG.PERCENT_LOG_NAME);

    log.appendRow([
      'Timestamp',
      'Person',
      'Class',
      'Block',
      'Subtopic',
      'Tasks',
      'Errors',
      'Percent',
      'Source Row',
      'Unique Key'
    ]);

    log.setFrozenRows(1);
    log.getRange('A:A').setNumberFormat('dd.MM.yyyy HH:mm:ss');
    log.getRange('H:H').setNumberFormat('0%');
    log.hideSheet();
  }

  return log;
}


function makePercentKey_(sheet, person, block, subtopic) {
  return JSON.stringify([
    sheet.getSheetId(),
    String(person).trim(),
    String(block).trim(),
    String(subtopic).trim()
  ]);
}


function getSavedPercentKeys_(log) {
  const keys = new Set();
  const lastRow = log.getLastRow();

  if (lastRow < 2) return keys;

  const values = log.getRange(2, 10, lastRow - 1, 1).getValues();

  values.forEach(row => {
    const key = String(row[0] || '');
    if (key) keys.add(key);
  });

  return keys;
}


function findPercentLogRows_(log, key) {
  const lastRow = log.getLastRow();
  if (lastRow < 2) return [];

  const values = log.getRange(2, 10, lastRow - 1, 1).getValues();
  const rows = [];

  values.forEach((value, index) => {
    if (String(value[0] || '') === key) {
      rows.push(index + 2);
    }
  });

  return rows;
}


/* ---------- ALL WEEKS + ALL-TIME PERCENT STATS ---------- */

function updateWeeklyStats() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const translationLog = getLog();
  const percentLog = getPercentLog_();

  let stats = ss.getSheetByName(CONFIG.STATS_NAME);
  if (!stats) {
    stats = ss.insertSheet(CONFIG.STATS_NAME);
  }

  const timezone = ss.getSpreadsheetTimeZone();
  const weeklyTotals = new Map();

  // Группируем переводы по неделям и людям.
  if (translationLog.getLastRow() >= 2) {
    const data = translationLog.getRange(
      2,
      1,
      translationLog.getLastRow() - 1,
      8
    ).getValues();

    data.forEach(record => {
      const timestamp = record[0];
      const person = String(record[4] || '').trim();
      const tasks = Number(record[5]) || 0;

      if (!(timestamp instanceof Date) || !person) return;

      const dateKey = Utilities.formatDate(
        timestamp,
        timezone,
        'yyyy-MM-dd'
      );
      const mondayKey = getMondayKey_(dateKey);

      if (!weeklyTotals.has(mondayKey)) {
        weeklyTotals.set(mondayKey, new Map());
      }

      const people = weeklyTotals.get(mondayKey);

      if (!people.has(person)) {
        people.set(person, { topics: 0, tasks: 0 });
      }

      const total = people.get(person);
      total.topics++;
      total.tasks += tasks;
    });
  }

  // Считаем общую статистику процентов за всё время.
  const percentTotals = new Map();

  if (percentLog.getLastRow() >= 2) {
    const data = percentLog.getRange(
      2,
      1,
      percentLog.getLastRow() - 1,
      10
    ).getValues();

    data.forEach(record => {
      const person = String(record[1] || '').trim();
      const tasks = Number(record[5]);
      const errors = Number(record[6]);

      if (
        !person ||
        !Number.isFinite(tasks) ||
        !Number.isFinite(errors) ||
        tasks <= 0
      ) {
        return;
      }

      if (!percentTotals.has(person)) {
        percentTotals.set(person, {
          topics: 0,
          tasks: 0,
          errors: 0
        });
      }

      const total = percentTotals.get(person);
      total.topics++;
      total.tasks += tasks;
      total.errors += errors;
    });
  }

  // Снимаем прежние объединения ячеек с датами недель.
  const maxRows = stats.getMaxRows();
  if (maxRows >= 2) {
    stats.getRange(2, 1, maxRows - 1, 1).breakApart();
  }

  stats.clearContents();

  // B — номер человека внутри блока недели; заголовок оставлен пустым.
  stats.getRange('A1:E1').setValues([[
    'Week',
    '',
    'Person',
    'Completed Topics',
    'Completed Tasks'
  ]]);

  const weekKeys = [...weeklyTotals.keys()]
    .sort((a, b) => b.localeCompare(a));

  let outputRow = 2;

  weekKeys.forEach((mondayKey, weekIndex) => {
    // Рейтинг недели: больше Completed Tasks — выше; при равенстве — больше тем, потом по имени.
    const people = [...weeklyTotals.get(mondayKey).entries()]
      .sort((a, b) =>
        b[1].tasks - a[1].tasks ||
        b[1].topics - a[1].topics ||
        a[0].localeCompare(b[0])
      );

    if (!people.length) return;

    const blockStartRow = outputRow;
    const weekLabel = formatWeekLabel_(mondayKey, timezone);

    const rows = people.map(([person, total], index) => [
      index === 0 ? weekLabel : '',
      index + 1,
      person,
      total.topics,
      total.tasks
    ]);

    stats.getRange(blockStartRow, 1, rows.length, 5)
      .setValues(rows);

    if (rows.length > 1) {
      stats.getRange(blockStartRow, 1, rows.length, 1).mergeVertically();
      stats.getRange(blockStartRow, 1)
        .setVerticalAlignment('middle');
    }

    outputRow += rows.length;

    // Две пустые строки между недельными блоками.
    if (weekIndex < weekKeys.length - 1) {
      outputRow += 2;
    }
  });

  // Общая статистика процентов за всё время.
  stats.getRange('G1:K1').setValues([[
    'Person',
    'Saved Topics',
    'Tasks',
    'Errors',
    'All-time Correct %'
  ]]);

  // Рейтинг за всё время: больше проверенных заданий (Tasks) — выше;
  // при равном количестве — выше процент правильных, потом по имени.
  const correctShare = (total) => (total.tasks - total.errors) / total.tasks;
  const percentRows = [...percentTotals.entries()]
    .sort((a, b) =>
      b[1].tasks - a[1].tasks ||
      correctShare(b[1]) - correctShare(a[1]) ||
      a[0].localeCompare(b[0])
    )
    .map(([person, total]) => [
      person,
      total.topics,
      total.tasks,
      total.errors,
      (total.tasks - total.errors) / total.tasks
    ]);

  if (percentRows.length) {
    stats.getRange(2, 7, percentRows.length, 5)
      .setValues(percentRows);
  }

  // Сбрасываем унаследованные форматы и задаём нужный формат явно:
  // H = Saved Topics, I = Tasks, J = Errors — обычные числа;
  // K = All-time Correct % — проценты.
  const formatRows = Math.max(stats.getMaxRows() - 1, 1);
  stats.getRange(2, 8, formatRows, 3).setNumberFormat('0');
  stats.getRange(2, 11, formatRows, 1).setNumberFormat('0%');

  // Недельные итоги также остаются числами.
  stats.getRange(2, 2, formatRows, 1).setNumberFormat('0');
  stats.getRange(2, 4, formatRows, 2).setNumberFormat('0');

  stats.setFrozenRows(1);
  stats.autoResizeColumns(1, 11);
}


function getMondayKey_(dateKey) {
  const parts = dateKey.split('-').map(Number);
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  const day = date.getUTCDay();
  const offset = day === 0 ? 6 : day - 1;

  date.setUTCDate(date.getUTCDate() - offset);

  return [
    date.getUTCFullYear(),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
    String(date.getUTCDate()).padStart(2, '0')
  ].join('-');
}


function formatWeekLabel_(mondayKey, timezone) {
  const parts = mondayKey.split('-').map(Number);
  const monday = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  const sunday = new Date(monday);
  sunday.setUTCDate(monday.getUTCDate() + 6);

  const start = Utilities.formatDate(monday, timezone, 'dd.MM.yyyy');
  const end = Utilities.formatDate(sunday, timezone, 'dd.MM.yyyy');

  return `${start} – ${end}`;
}


/* ---------- ONE-TIME CLEANUP ---------- */

/**
 * Один раз запустите из редактора Apps Script,
 * чтобы удалить старые автоматические триггеры процентов.
 */
function removeOldPercentTrigger() {
  const triggers = ScriptApp.getProjectTriggers();
  let removed = 0;

  triggers.forEach(trigger => {
    const handler = trigger.getHandlerFunction();

    if (
      handler === 'handlePercentEdit' ||
      handler === 'recalculateAllPercentages'
    ) {
      ScriptApp.deleteTrigger(trigger);
      removed++;
    }
  });

  SpreadsheetApp.getActiveSpreadsheet().toast(
    `Старых триггеров процентов удалено: ${removed}.`
  );
}


/* ==========================================
   TESTBOR STATS — статистика задач и Remember из TestBor
   (меню «TestBor», лист Stats, лист «История»)
   ========================================== */

/**
 * TestBor → Google Таблица: статистика задач и Remember по классам.
 *
 * Скрипт сам входит в TestBor (e-mail и пароль хранятся в настройках скрипта), собирает
 * «Всего / Одобрено / Черновик / В ожидании / Отклонено / Повторно утвердить / Без статуса»
 * по каждому классу источника и пишет числа в таблицы «Translate» и «Remember» на листе Stats.
 * Ячейки с формулами и оформление не трогаются. Каждый запуск дописывается в лист «История».
 * Расширение TestBor Inspector для этого не нужно (но оно по-прежнему может присылать цифры сюда, см. doPost).
 *
 * Установка (один раз):
 *  1. Этот файл содержит и «Переводы», и «TestBor» — в проекте должен быть только он.
 *  2. Обновить таблицу → меню «TestBor → Настроить вход» → e-mail и пароль админки TestBor.
 *  3. «TestBor → Обновить стату». По желанию: «TestBor → Обновлять каждый день».
 *
 * Пароль хранится в свойствах скрипта: его может прочитать любой, кто может редактировать этот скрипт.
 */

const TB_CONFIG = {
  sheetName: "Stats",       // лист с таблицами Translate и Remember; пусто — первый лист
  sourceId: 152,            // источник данных TestBor (01. Общая математика)
  titles: {                 // заголовок таблицы (левая верхняя ячейка) -> что в неё писать
    Translate: "questions",
    Remember: "remembers"
  },
  historySheet: "История",  // пусто — историю не вести
  api: "https://api.testbor.com",
  language: "ru",           // язык ответов TestBor (названия классов)
  dailyHour: 7              // во сколько обновлять при «Обновлять каждый день»
};

// подпись строки в первой колонке таблицы -> статус
const TB_ROW_KEYS = {
  "все": "ALL", "всего": "ALL", "all": "ALL", "total all": "ALL",
  "approve": "APPROVED", "approved": "APPROVED", "одобрено": "APPROVED",
  "draft": "DRAFT", "черновик": "DRAFT",
  "pending": "PENDING_APPROVAL", "в ожидании": "PENDING_APPROVAL",
  "reject": "REJECTED", "rejected": "REJECTED", "отклонено": "REJECTED",
  "re-approve": "RE_APPROVE", "reapprove": "RE_APPROVE", "повторно утвердить": "RE_APPROVE",
  "empty": "NONE", "без статуса": "NONE",
  "не одобрено": "NOT_APPROVED"
};

const TB_STATUSES = [null, "APPROVED", "DRAFT", "PENDING_APPROVAL", "REJECTED", "RE_APPROVE"];
const TB_KIND_LABELS = { questions: "Задачи", remembers: "Remember" };

// Тексты запросов TestBor (только чтение + вход). Совпадают с теми, что шлёт сам сайт.
const TB_Q = {
  login: "query LoginWithEmail($email: String!, $password: String!) { loginWithEmail(email: $email, password: $password) { token refreshToken } }",
  refresh: "query RefreshToken { refreshToken { token refreshToken } }",
  sources: "query ListSources($page: Int, $size: Int) { listSources(page: $page, size: $size) { items { name id } } }",
  children: "query TopicFolderChildren($sourceId: BigInteger!, $parentTopicId: BigInteger) { listTopicFolderChildren(sourceId: $sourceId, parentTopicId: $parentTopicId) { name folder id rowNumber } }",
  questions: "query ListQuestions($page: Int, $size: Int, $query: QuestionQueryInput) { listQuestions(page: $page, size: $size, query: $query) { totalCount } }",
  remembers: "query ListRemembers($page: Int, $size: Int, $query: RememberQueryInput) { listRemembers(page: $page, size: $size, query: $query) { totalCount } }"
};


/* ---------- MENU ---------- */

function tbAddMenu() {
  SpreadsheetApp.getUi().createMenu("TestBor")
    .addItem("Обновить стату", "tbRefreshStats")
    .addSeparator()
    .addItem("Настроить вход", "tbLoginDialog")
    .addItem("Обновлять каждый день", "tbEnableDaily")
    .addItem("Не обновлять автоматически", "tbDisableDaily")
    .addToUi();
}


/* ---------- ВХОД ---------- */

function tbLoginDialog() {
  const email = PropertiesService.getScriptProperties().getProperty("TB_EMAIL") || "";
  const html = HtmlService.createHtmlOutput(
    '<div style="font:14px sans-serif">' +
    '<p>Логин админки TestBor. Хранится в настройках этого скрипта — его видят те, кто может редактировать скрипт.</p>' +
    '<p><input id="e" type="email" placeholder="e-mail" style="width:100%;padding:6px" value="' + tbEsc_(email) + '"></p>' +
    '<p><input id="p" type="password" placeholder="пароль" style="width:100%;padding:6px"></p>' +
    '<p><button id="b" onclick="save()" style="padding:6px 14px">Сохранить и проверить</button> <span id="s"></span></p></div>' +
    '<script>function save(){var b=document.getElementById("b"),s=document.getElementById("s");b.disabled=true;s.textContent="Проверяю…";' +
    'google.script.run.withSuccessHandler(function(r){s.textContent=r;b.disabled=false;})' +
    '.withFailureHandler(function(e){s.textContent="Ошибка: "+e.message;b.disabled=false;})' +
    '.tbSaveLogin(document.getElementById("e").value,document.getElementById("p").value);}</script>'
  ).setWidth(400).setHeight(260);
  SpreadsheetApp.getUi().showModalDialog(html, "TestBor: вход");
}

/** Вызывается из окна «Настроить вход». Проверяет логин и сохраняет его. */
function tbSaveLogin(email, password) {
  email = String(email || "").trim();
  if (!email || !password) throw new Error("нужны e-mail и пароль");
  const res = tbLoginRequest_(email, password); // бросит ошибку, если вход не прошёл
  const props = PropertiesService.getScriptProperties();
  props.setProperties({ TB_EMAIL: email, TB_PASSWORD: String(password) });
  tbStoreTokens_(res.token, res.refreshToken);
  return "Вход работает ✓ Теперь «TestBor → Обновить стату».";
}

function tbLoginRequest_(email, password) {
  const r = tbPost_("/auth/graphql", TB_Q.login, { email: email, password: password }, null);
  const d = r.data && r.data.loginWithEmail;
  if (!d || !d.token) throw new Error("TestBor не пустил: " + tbErrText_(r));
  return d;
}

function tbStoreTokens_(token, refreshToken) {
  const p = { TB_TOKEN: token || "" };
  if (refreshToken) p.TB_REFRESH = refreshToken;
  PropertiesService.getScriptProperties().setProperties(p);
}

/** Время истечения JWT (мс) или 0, если токен не JWT. */
function tbJwtExp_(token) {
  try {
    const part = String(token).split(".")[1];
    const json = Utilities.newBlob(Utilities.base64DecodeWebSafe(part + "===".slice((part.length + 3) % 4))).getDataAsString();
    const exp = JSON.parse(json).exp;
    return exp ? exp * 1000 : 0;
  } catch (e) {
    return 0;
  }
}

/** Действующий токен: сохранённый → продлённый по refreshToken → новый вход по паролю. */
function tbToken_(force) {
  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty("TB_TOKEN");
  if (!force && token) {
    const exp = tbJwtExp_(token);
    if (!exp || exp > Date.now() + 60 * 1000) return token;
  }
  const refresh = props.getProperty("TB_REFRESH");
  if (refresh) {
    try {
      const r = tbPost_("/auth/graphql", TB_Q.refresh, {}, refresh);
      const d = r.data && r.data.refreshToken;
      if (d && d.token) { tbStoreTokens_(d.token, d.refreshToken); return d.token; }
    } catch (e) { /* refreshToken протух — входим заново */ }
  }
  const email = props.getProperty("TB_EMAIL"), password = props.getProperty("TB_PASSWORD");
  if (!email || !password) throw new Error("не настроен вход: меню «TestBor → Настроить вход»");
  const d = tbLoginRequest_(email, password);
  tbStoreTokens_(d.token, d.refreshToken);
  return d.token;
}


/* ---------- ЗАПРОСЫ К TESTBOR ---------- */

function tbRequest_(path, query, variables, token) {
  const headers = { "accept": "application/graphql-response+json, application/json", "accept-language": TB_CONFIG.language };
  if (token) headers.authorization = "Bearer " + token;
  return {
    url: TB_CONFIG.api + path,
    method: "post",
    contentType: "application/json",
    headers: headers,
    payload: JSON.stringify({ query: query, variables: variables || {} }),
    muteHttpExceptions: true
  };
}

function tbParse_(resp) {
  const code = resp.getResponseCode();
  let json = null;
  try { json = JSON.parse(resp.getContentText()); } catch (e) { /* не JSON */ }
  if (code === 401 || code === 403) return { auth: true, json: json, code: code };
  if (!json) throw new Error("TestBor ответил " + code + ": " + resp.getContentText().slice(0, 200));
  return { auth: false, json: json, code: code };
}

function tbErrText_(json) {
  return json && json.errors ? json.errors.map(function (e) { return e.message; }).join("; ") : "нет данных";
}

function tbIsAuthError_(json) {
  return !!(json && json.errors && json.errors.some(function (e) {
    return /unauthori|forbidden|expired|token|not authenticated/i.test(e.message || "");
  }));
}

/** Один запрос; при ошибке входа — один повтор с новым токеном. */
function tbPost_(path, query, variables, token) {
  const r = tbParse_(UrlFetchApp.fetch(TB_CONFIG.api + path, tbRequest_(path, query, variables, token)));
  if (r.auth) throw new Error("TestBor: нет доступа (" + r.code + ")");
  return r.json;
}

function tbCore_(query, variables) {
  const once = function (token) {
    return tbParse_(UrlFetchApp.fetch(TB_CONFIG.api + "/core/graphql", tbRequest_("/core/graphql", query, variables, token)));
  };
  let r = once(tbToken_(false));
  // 401/403 или «token expired» — продлеваем токен (или входим заново) и повторяем один раз
  if (r.auth || tbIsAuthError_(r.json)) r = once(tbToken_(true));
  if (r.auth) throw new Error("TestBor: нет доступа (" + r.code + ") — проверьте логин в «TestBor → Настроить вход»");
  if (r.json.errors && !r.json.data) throw new Error("TestBor: " + tbErrText_(r.json));
  return r.json.data;
}

/** Много запросов к core параллельно (UrlFetchApp.fetchAll), пачками. -> массив data. */
function tbCoreAll_(items) {
  let token = tbToken_(false);
  const out = new Array(items.length);
  const BATCH = 40;
  for (let i = 0; i < items.length; i += BATCH) {
    const part = items.slice(i, i + BATCH);
    let resps = UrlFetchApp.fetchAll(part.map(function (it) { return tbRequest_("/core/graphql", it.query, it.variables, token); }));
    let parsed = resps.map(tbParse_);
    if (parsed.some(function (r) { return r.auth || tbIsAuthError_(r.json); })) {
      token = tbToken_(true);
      resps = UrlFetchApp.fetchAll(part.map(function (it) { return tbRequest_("/core/graphql", it.query, it.variables, token); }));
      parsed = resps.map(tbParse_);
    }
    parsed.forEach(function (r, j) {
      if (r.auth) throw new Error("TestBor: нет доступа (" + r.code + ")");
      if (r.json.errors && !r.json.data) throw new Error("TestBor: " + tbErrText_(r.json));
      out[i + j] = r.json.data;
    });
  }
  return out;
}


/* ---------- СБОР И ЗАПИСЬ ---------- */

/** Собирает задачи и Remember по классам источника -> { source, tables } (тот же формат, что шлёт расширение). */
function tbCollect_() {
  const sourceId = TB_CONFIG.sourceId;
  const srcData = tbCore_(TB_Q.sources, { page: 1, size: 50 });
  const src = ((srcData.listSources && srcData.listSources.items) || []).filter(function (s) { return Number(s.id) === sourceId; })[0];
  const kids = (tbCore_(TB_Q.children, { sourceId: sourceId }).listTopicFolderChildren || [])
    .slice().sort(function (a, b) { return (a.rowNumber || 0) - (b.rowNumber || 0); });

  const items = [];
  ["questions", "remembers"].forEach(function (kind) {
    kids.forEach(function (t) {
      TB_STATUSES.forEach(function (st) {
        const q = { topicIds: [t.id] };
        if (st) q.status = st;
        items.push({ kind: kind, topic: t.name, status: st || "ALL", query: TB_Q[kind], variables: { page: 1, size: 1, query: q } });
      });
    });
  });
  const data = tbCoreAll_(items);

  const tables = {};
  ["questions", "remembers"].forEach(function (kind) {
    const counts = {};
    kids.forEach(function (t) { counts[t.name] = {}; });
    tables[kind] = { columns: kids.map(function (t) { return t.name; }), counts: counts };
  });
  items.forEach(function (it, i) {
    const d = data[i];
    const box = kind => d && d[kind === "questions" ? "listQuestions" : "listRemembers"];
    const n = box(it.kind) ? box(it.kind).totalCount : null;
    tables[it.kind].counts[it.topic][it.status] = typeof n === "number" ? n : null;
  });
  ["questions", "remembers"].forEach(function (kind) {
    const t = tables[kind];
    const total = {};
    t.columns.forEach(function (name) {
      const c = t.counts[name];
      const byStatus = TB_STATUSES.slice(1).reduce(function (s, st) { return s + (c[st] || 0); }, 0);
      c.NONE = c.ALL != null ? Math.max(0, c.ALL - byStatus) : null;
      Object.keys(c).forEach(function (k) { total[k] = (total[k] || 0) + (c[k] || 0); });
    });
    t.counts.Total = total;
  });
  return { source: { id: sourceId, name: src ? src.name : String(sourceId) }, tables: tables, generatedAt: new Date().toISOString() };
}

function tbWrite_(data) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = TB_CONFIG.sheetName ? ss.getSheetByName(TB_CONFIG.sheetName) : ss.getSheets()[0];
  if (!sheet) throw new Error("лист «" + TB_CONFIG.sheetName + "» не найден");
  const report = [];
  for (const title in TB_CONFIG.titles) {
    const kind = TB_CONFIG.titles[title];
    if (data.tables && data.tables[kind]) report.push(tbFillTable(sheet, title, data.tables[kind]));
  }
  if (TB_CONFIG.historySheet) tbAppendHistory(ss, data);
  return report;
}

/** Меню «TestBor → Обновить стату» и ежедневный триггер. */
function tbRefreshStats() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error("уже обновляется, попробуйте через минуту");
  const started = Date.now();
  try {
    tbToast_("Собираю статистику TestBor…");
    const report = tbWrite_(tbCollect_());
    const msg = "Стата обновлена за " + Math.round((Date.now() - started) / 1000) + " с. " + report.join("; ");
    tbToast_(msg);
    return msg;
  } catch (e) {
    tbToast_("Не получилось: " + e.message);
    throw e;
  } finally {
    lock.releaseLock();
  }
}

function tbToast_(text) {
  try { SpreadsheetApp.getActiveSpreadsheet().toast(text, "TestBor", 10); } catch (e) { /* запуск по триггеру */ }
}


/* ---------- АВТООБНОВЛЕНИЕ ---------- */

function tbEnableDaily() {
  tbDisableDaily(true);
  ScriptApp.newTrigger("tbRefreshStats").timeBased().everyDays(1).atHour(TB_CONFIG.dailyHour).create();
  tbToast_("Стата будет обновляться каждый день около " + TB_CONFIG.dailyHour + ":00.");
}

function tbDisableDaily(silent) {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "tbRefreshStats") ScriptApp.deleteTrigger(t);
  });
  if (silent !== true) tbToast_("Автообновление выключено.");
}


/* ---------- ПРИЁМ ОТ РАСШИРЕНИЯ (необязательно) ---------- */
// Расширение TestBor Inspector тоже может присылать цифры: веб-приложение + ключ из tbSetup.

function tbSetup() {
  const props = PropertiesService.getScriptProperties();
  let secret = props.getProperty("SECRET");
  if (!secret) {
    secret = Utilities.getUuid().replace(/-/g, "");
    props.setProperty("SECRET", secret);
  }
  return tbShowKey();
}

function tbShowKey() {
  const secret = PropertiesService.getScriptProperties().getProperty("SECRET");
  const text = secret ? "Секретный ключ для расширения:\n\n" + secret : "Ключа ещё нет — запустите tbSetup.";
  Logger.log(text);
  try { SpreadsheetApp.getUi().alert(text); } catch (e) { /* запуск не из таблицы */ }
  return secret;
}

function doGet() {
  return tbJson({ ok: true, app: "TestBor stats", time: new Date().toISOString() });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const data = JSON.parse((e && e.postData && e.postData.contents) || "{}");
    const secret = PropertiesService.getScriptProperties().getProperty("SECRET");
    if (!secret) return tbJson({ ok: false, error: "в скрипте ещё нет ключа: запустите функцию tbSetup и вставьте показанный ключ в расширение" });
    if (data.secret !== secret) return tbJson({ ok: false, error: "ключ не совпадает: запустите tbShowKey в Apps Script и вставьте в расширение именно его (не ID развёртывания)" });
    return tbJson({ ok: true, report: tbWrite_(data) });
  } catch (err) {
    return tbJson({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}


/* ---------- ЗАПИСЬ В ЛИСТ ---------- */

function tbNorm(v) {
  return String(v == null ? "" : v).trim().toLowerCase().replace(/\s+/g, " ");
}

/** Пишет числа в таблицу с заголовком title. Формулы остаются формулами. */
function tbFillTable(sheet, title, table) {
  const range = sheet.getDataRange();
  const values = range.getValues();
  const formulas = range.getFormulas();
  let r0 = -1, c0 = -1;
  for (let r = 0; r < values.length && r0 < 0; r++) {
    for (let c = 0; c < values[r].length; c++) {
      if (tbNorm(values[r][c]) === tbNorm(title)) { r0 = r; c0 = c; break; }
    }
  }
  if (r0 < 0) return title + ": заголовок не найден";

  const counts = {};
  for (const name in table.counts) counts[tbNorm(name)] = table.counts[name];
  const header = values[r0];
  let lastRow = r0;
  for (let r = r0 + 1; r < values.length && tbNorm(values[r][c0]); r++) lastRow = r;
  if (lastRow === r0) return title + ": под заголовком нет строк со статусами";

  const block = sheet.getRange(r0 + 2, c0 + 2, lastRow - r0, header.length - c0 - 1);
  const out = block.getValues();
  let written = 0, missing = {};
  for (let r = r0 + 1; r <= lastRow; r++) {
    const key = TB_ROW_KEYS[tbNorm(values[r][c0])];
    for (let c = c0 + 1; c < header.length; c++) {
      const i = r - r0 - 1, j = c - c0 - 1;
      if (formulas[r][c]) { out[i][j] = formulas[r][c]; continue; }
      if (!key) continue;
      const col = tbNorm(header[c]);
      if (!col) continue;
      const cnt = counts[col];
      if (!cnt) { missing[header[c]] = true; continue; }
      const v = key === "NOT_APPROVED" ? (cnt.ALL != null ? cnt.ALL - (cnt.APPROVED || 0) : null) : cnt[key];
      if (v == null) continue;
      out[i][j] = v;
      written++;
    }
  }
  block.setValues(out);
  const miss = Object.keys(missing);
  return title + ": записано ячеек " + written + (miss.length ? "; нет данных для колонок: " + miss.join(", ") : "");
}

function tbAppendHistory(ss, data) {
  let sh = ss.getSheetByName(TB_CONFIG.historySheet);
  if (!sh) {
    sh = ss.insertSheet(TB_CONFIG.historySheet);
    sh.appendRow(["Дата", "Что", "Тема", "Всего", "Одобрено", "Черновик", "В ожидании", "Отклонено", "Повторно утвердить", "Без статуса"]);
    sh.setFrozenRows(1);
  }
  const when = data.generatedAt ? new Date(data.generatedAt) : new Date();
  const rows = [];
  for (const kind in (data.tables || {})) {
    const t = data.tables[kind];
    for (const name of t.columns.concat(["Total"])) {
      const c = t.counts[name];
      if (!c) continue;
      rows.push([when, TB_KIND_LABELS[kind] || kind, name, c.ALL, c.APPROVED, c.DRAFT, c.PENDING_APPROVAL, c.REJECTED, c.RE_APPROVE, c.NONE]);
    }
  }
  if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
}

function tbJson(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function tbEsc_(s) {
  return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
}
