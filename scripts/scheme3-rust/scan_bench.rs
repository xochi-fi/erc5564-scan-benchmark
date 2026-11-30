//! Scans a src/scheme3/fixture.ts rows.bin with the ERC-8441 Rust reference (namnc/pq-stealth-scheme3-public@9e05321).
//! usage: cargo run --release -p pqsa-per-payment --example scan_bench -- ROWS.bin KEYGEN_SEED_HEX
use pqsa_core::StealthScheme;
use pqsa_per_payment::SchemeId3;
use std::time::Instant;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let rows = std::fs::read(&args[1]).expect("rows");
    let seed = hex::decode(&args[2]).expect("seed hex");
    let (meta, _, tracking) = SchemeId3::keygen(&seed).expect("keygen");
    let scanner = SchemeId3::bind(&tracking, &meta).expect("bind");
    const ROW: usize = 1121 + 1 + 20;
    let n = rows.len() / ROW;
    let anns: Vec<_> = (0..n).map(|i| {
        let r = &rows[i * ROW..(i + 1) * ROW];
        let addr: [u8; 20] = r[1122..].try_into().unwrap();
        SchemeId3::announcement_from_bytes(&addr, &r[..1121], &r[1121..1122]).expect("announcement")
    }).collect();
    let t = Instant::now();
    let hits: Vec<usize> = anns.iter().enumerate().filter(|(_, a)| SchemeId3::scan(&scanner, a).is_some()).map(|(i, _)| i).collect();
    let ms = t.elapsed().as_secs_f64() * 1e3;
    println!("{{\"count\":{n},\"scanMs\":{ms},\"matches\":{hits:?}}}");
}
