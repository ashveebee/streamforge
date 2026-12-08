import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { isSample, isStuck, matchTitle, MATCHING_REJECTION, normaliseTitle, similarity, stripYear } from '../server/services/import/shared.js';
import { epLabel } from '../server/services/import/sonarr.js';

describe('normalising titles', () => {
  test('drops articles, accents, apostrophes and punctuation', () => {
    assert.equal(normaliseTitle('The Office (US)'), 'office us');
    assert.equal(normaliseTitle('Amélie'), 'amelie');
    assert.equal(normaliseTitle("Grey's Anatomy"), 'greys anatomy');
    assert.equal(normaliseTitle('Law & Order: SVU'), 'law and order svu');
    assert.equal(stripYear('dune 2021'), 'dune');
  });

  test('similarity is 1 for the same letters and low for different titles', () => {
    assert.equal(similarity('the office', 'theoffice'), 1);
    assert.ok(similarity('battlestar galactica', 'battlestar galactca') > 0.9);
    assert.ok(similarity('dune', 'heat') < 0.3);
    assert.equal(similarity('a', 'b'), 0);
  });
});

describe('matchTitle', () => {
  const library = [
    { id: 1, title: 'The Office (US)', year: 2005 },
    { id: 2, title: 'The Office', year: 2001, alternateTitles: [{ title: 'The Office (UK)' }] },
    { id: 3, title: 'Dune', year: 1984 },
    { id: 4, title: 'Dune', year: 2021 },
    { id: 5, title: 'Shōgun', year: 2024, originalTitle: 'Shogun' },
    { id: 6, title: 'Battlestar Galactica', year: 2004 },
  ];

  test('exact and alternate titles', () => {
    assert.equal(matchTitle('The Office US', library)?.id, 1);
    assert.equal(matchTitle('The Office UK', library)?.id, 2);
    assert.equal(matchTitle('Shogun', library)?.id, 5);
  });

  test('a year picks between remakes; without one it won’t guess', () => {
    assert.equal(matchTitle('Dune', library, 2021)?.id, 4);
    assert.equal(matchTitle('Dune 1984', library)?.id, 3);
    assert.equal(matchTitle('Dune', library), undefined);
  });

  test('close misspellings match; distant ones don’t', () => {
    assert.equal(matchTitle('Battlestar Galactca', library)?.id, 6);
    assert.equal(matchTitle('Battle Star', library), undefined);
    assert.equal(matchTitle('2021', library), undefined);
  });

  test('entries more than a year off are ruled out', () => {
    assert.equal(matchTitle('Battlestar Galactica', library, 1978), undefined);
  });
});

describe('stuck downloads', () => {
  test('which queue states count as stuck', () => {
    assert.ok(isStuck({ trackedDownloadState: 'importBlocked' }));
    assert.ok(isStuck({ trackedDownloadState: 'importFailed' }));
    assert.ok(isStuck({ trackedDownloadState: 'importPending', trackedDownloadStatus: 'warning' }));
    assert.ok(!isStuck({ trackedDownloadState: 'importPending', trackedDownloadStatus: 'ok' }));
    assert.ok(!isStuck({ trackedDownloadState: 'downloading' }));
  });

  test('matching rejections versus real ones', () => {
    for (const m of ['Unknown Series', 'Unable to parse file', 'Episode wasn\'t found', 'Found matching series via grab history, but release was matched to series by ID']) assert.match(m, MATCHING_REJECTION);
    for (const m of ['Not an upgrade for existing episode file(s)', 'Sample', 'Not enough free space']) assert.doesNotMatch(m, MATCHING_REJECTION);
  });

  test('samples', () => {
    assert.ok(isSample('movie-sample.mkv'));
    assert.ok(isSample('Sample/movie.mkv'));
    assert.ok(!isSample('samplers.of.life.mkv'));
  });

  test('episode labels', () => {
    const ep = (s: number, e: number) => ({ id: s * 100 + e, seasonNumber: s, episodeNumber: e, title: '' });
    assert.equal(epLabel([ep(1, 2)]), 'S01E02');
    assert.equal(epLabel([ep(2, 4), ep(2, 3)]), 'S02E03–E04');
    assert.equal(epLabel([]), undefined);
  });
});
