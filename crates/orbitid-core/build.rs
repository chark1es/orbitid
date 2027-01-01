//! The migrations are embedded by `sqlx::migrate!`. Cargo does not see a file
//! added to that folder by itself, so an incremental build could ship without it.

fn main() {
    println!("cargo:rerun-if-changed=migrations");
}
